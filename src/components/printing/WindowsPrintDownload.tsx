import { useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { compareWindowsPrintVersions, resolveWindowsPrintReleaseConfig, verifyWindowsPrintRelease, verifyWindowsPrintPackage, windowsPrintDownloadUrl, type WindowsPrintRelease, type ReleaseConfig } from './windowsPrintRelease';

const config = resolveWindowsPrintReleaseConfig({
  repository: import.meta.env.VITE_KOMA_PRINT_DISTRIBUTION_REPO,
  publicKey: import.meta.env.VITE_KOMA_PRINT_RELEASE_PUBLIC_KEY,
  envelope: import.meta.env.VITE_KOMA_PRINT_WINDOWS_RELEASE,
});

export function WindowsPrintDownload({ localAgentIdentified, installedVersion, releaseConfig = config }: {
  localAgentIdentified: boolean;
  installedVersion?: string;
  releaseConfig?: ReleaseConfig;
}) {
  const [checked, setChecked] = useState<{ config: ReleaseConfig; release: WindowsPrintRelease | null } | null>(null);
  const [verification, setVerification] = useState<'checking' | 'valid' | 'invalid' | null>(null);
  const verificationGeneration = useRef(0);
  // Never reuse the previous configuration's signed URL during an async change.
  const release = checked?.config === releaseConfig ? checked.release : null;
  const checking = checked?.config !== releaseConfig
    && Boolean(releaseConfig.repository && releaseConfig.publicKey && releaseConfig.envelope);
  const comparison = release && localAgentIdentified
    ? compareWindowsPrintVersions(installedVersion, release.version)
    : null;
  const updateAvailable = comparison === -1;
  const canDownload = release && (!localAgentIdentified || comparison === null || updateAvailable);

  useEffect(() => {
    let active = true;
    setVerification(null);
    verificationGeneration.current++;
    void verifyWindowsPrintRelease(releaseConfig).then(value => {
      if (active) setChecked({ config: releaseConfig, release: value });
    });
    return () => { active = false; verificationGeneration.current++; };
  }, [releaseConfig]);

  return (
    <div aria-label="Instalação do KÔMA Print para Windows" className="flex flex-col gap-2 border-t border-koma-border px-3.5 py-3 sm:flex-row sm:items-start sm:justify-between sm:px-5">
      <div className="min-w-0">
        <h5 className="text-sm font-semibold text-koma-foreground">KÔMA Print para Windows</h5>
        {localAgentIdentified && (
          <p className="mt-0.5 text-xs text-koma-muted">
            {installedVersion
              ? `Versão instalada: ${installedVersion}.`
              : 'Não foi possível confirmar a versão instalada.'}
          </p>
        )}
        {canDownload && (
          <p className="mt-0.5 text-xs leading-relaxed text-koma-muted">
            Baixe o ZIP, extraia todos os arquivos e abra <strong>INSTALAR-KOMA-WINDOWS.cmd</strong>.
            O mesmo instalador reconhece uma instalação existente e mantém o vínculo e as configurações.
            {localAgentIdentified && ' Se o agente estiver em execução, o instalador mantém a versão em uso e orienta como seguir.'}
          </p>
        )}
        {release && (
          <details className="mt-1 text-xs text-koma-muted">
            <summary className="cursor-pointer">Versão disponível: {release.version} · verificar integridade</summary>
            <p className="mt-1">A assinatura dos metadados foi verificada. Confira a integridade do ZIP baixado antes de executar o instalador:</p>
            <code className="block break-all text-koma-foreground">{release.sha256}</code>
            <p className="mt-1">Selecione o ZIP baixado. O arquivo não sai deste computador.</p>
            <label className="mt-2 inline-flex min-h-11 cursor-pointer items-center rounded-lg border border-koma-border px-3 font-semibold text-koma-foreground focus-within:ring-2 focus-within:ring-emerald-500">
              Conferir arquivo baixado
              <input type="file" accept=".zip,application/zip" className="sr-only" aria-label="Conferir arquivo baixado"
                onChange={event => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = '';
                  if (!file) return;
                  const generation = ++verificationGeneration.current;
                  setVerification('checking');
                  void verifyWindowsPrintPackage(file, release).then(valid => {
                    if (verificationGeneration.current === generation) setVerification(valid ? 'valid' : 'invalid');
                  });
                }} />
            </label>
            {verification && <p role="status" className="mt-1 font-semibold text-koma-foreground">
              {verification === 'checking' ? 'Conferindo o arquivo…' : verification === 'valid'
                ? 'Integridade confirmada: o arquivo corresponde à versão aprovada.'
                : 'Não foi possível confirmar a integridade deste arquivo. Não execute o instalador.'}
            </p>}
          </details>
        )}
        {release && !canDownload && (
          <p className="mt-1 text-xs font-medium text-koma-muted">Nenhuma atualização disponível para a versão instalada.</p>
        )}
        {!release && (
          <p className="mt-1 text-xs font-medium text-koma-muted">
            {checking ? 'Conferindo o pacote oficial…' : 'Download indisponível: nenhuma versão oficial com metadados assinados foi validada.'}
          </p>
        )}
      </div>
      {canDownload && (
        <a href={windowsPrintDownloadUrl(release)} className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl border border-koma-border px-4 text-sm font-semibold text-koma-foreground hover:bg-koma-raised">
          <Download size={16} aria-hidden="true" /> {updateAvailable ? 'Baixar atualização para Windows' : 'Baixar KÔMA Print para Windows'}
        </a>
      )}
    </div>
  );
}
