import { useEffect, useRef, useState } from 'react';
import { Smartphone } from 'lucide-react';
import { snapshotFetch as fetch } from '../../utils/snapshotFetch';

import { ANDROID_PRINT_PACKAGE, androidPrintDownloadUrl, androidPrintUpdateAvailable, verifyAndroidApk, verifyAndroidRelease, type AndroidRelease } from './androidPrintRelease';

const releasePromise = verifyAndroidRelease(
  import.meta.env.VITE_KOMA_PRINT_ANDROID_RELEASE_PUBLIC_KEY,
  import.meta.env.VITE_KOMA_PRINT_ANDROID_RELEASE,
  import.meta.env.VITE_KOMA_PRINT_ANDROID_APK_CERT_SHA256,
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

export function AndroidPrintSetup({ apiBaseUrl, authHeaders, restaurantId, paired, online, installedVersion }: {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  restaurantId?: number;
  paired: boolean;
  online: boolean;
  installedVersion?: string;
}) {
  const [pending, setPending] = useState(false);
  const [link, setLink] = useState('');
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const [apkCheck, setApkCheck] = useState('');
  const verifySequence = useRef(0);
  const [release, setRelease] = useState<AndroidRelease | null>(null);
  useEffect(() => {
    let active = true;
    void releasePromise.then(value => { if (active) setRelease(value); });
    return () => { active = false; };
  }, []);
  const update = release ? androidPrintUpdateAvailable(installedVersion, release.version) : null;
  const download = release && update !== false ? androidPrintDownloadUrl(release) : null;
  if (online && !download) return null;

  async function prepareLink() {
    if (!restaurantId || inFlight.current || link) return;
    inFlight.current = true;
    setPending(true);
    setError('');
    try {
      const agentId = `android-bt-${crypto.randomUUID().replace(/-/g, '')}`;
      const response = await fetch(`${apiBaseUrl}/api/print-agents/register`, {
        method: 'POST',
        signal: AbortSignal.timeout(12_000),
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ agent_id: agentId, is_primary: false }),
      });
      const data = await response.json().catch(() => null);
      if (response.status === 401 || response.status === 403) {
        setError('Entre no Caixa com um perfil que pode vincular impressoras e tente novamente.');
        return;
      }
      if (!response.ok || data?.restaurante_id !== restaurantId
        || data?.agent_id !== agentId || typeof data?.agent_token !== 'string' || !data.agent_token) {
        setError('O KÔMA não confirmou o vínculo. Confira a loja e a internet antes de tentar novamente.');
        return;
      }
      try {
        // Only the identifier, never the credential, is persisted in the browser.
        window.localStorage.setItem(mobileAgentKey(restaurantId), agentId);
      } catch {
        // A private browser can still open the app and complete the pairing.
      }
      setLink(androidIntent('connect', new URLSearchParams({
        backend: apiBaseUrl,
        tenant: String(restaurantId),
        name: typeof data.restaurant_name === 'string' && data.restaurant_name ? data.restaurant_name : 'Restaurante KÔMA',
        agent_id: agentId,
        token: data.agent_token,
      })));
    } catch {
      setError('Não foi possível confirmar o vínculo. Confira a internet e tente novamente.');
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return (
    <section id="koma-print-android-setup" aria-label="Configuração de impressão no celular"
      className="space-y-3 border-t border-koma-border px-3.5 py-3 sm:px-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h5 className="text-sm font-semibold text-koma-foreground">KÔMA Print para Android</h5>
          <p className="mt-0.5 text-sm leading-snug text-koma-muted">
            {link ? 'Abra o app e confirme a loja. Depois, escolha a impressora e imprima um teste.'
              : paired ? 'Abra o app para conferir o vínculo e o Bluetooth.'
                : 'Instale o app e depois vincule este celular à loja.'}
          </p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          {download && <a href={download} rel="noreferrer"
            className={paired ? secondaryClass : primaryClass}>{update ? 'Baixar atualização Android' : 'Baixar APK oficial'}</a>}
          {!online && (link || paired ? <a href={link || androidIntent('start')} className={primaryClass}
            rel="noreferrer" referrerPolicy="no-referrer"><Smartphone size={16} aria-hidden="true" />Abrir KÔMA Print</a>
            : <button type="button" onClick={() => void prepareLink()} disabled={pending || !restaurantId}
              className={download ? secondaryClass : primaryClass} title={!restaurantId ? 'Aguarde a identificação da loja' : undefined}><Smartphone size={16} aria-hidden="true" />
              {pending ? 'Preparando vínculo…' : 'Já instalei. Vincular celular'}</button>)}
        </div>
      </div>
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
        {release && <p className="mt-2 text-sm text-koma-muted">Versão oficial: {release.version}. Para atualizar, não desinstale a versão antiga. Se o Android recusar a assinatura, deixe a instalação antiga intacta e procure o KÔMA.</p>}
        <p className="mt-2 text-sm text-koma-muted">Se o app não abrir, volte aqui no Chrome do Android. Se não sair papel, confira se escolheu a térmica correta no app.</p>
      </details>
    </section>
  );
}
