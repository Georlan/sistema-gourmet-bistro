import { useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { verifyWindowsPrintRelease, verifyWindowsPrintPackage, windowsPrintDownloadUrl, type WindowsPrintRelease, type ReleaseConfig } from './windowsPrintRelease';

const config = {
  repository: import.meta.env.VITE_KOMA_PRINT_DISTRIBUTION_REPO,
  publicKey: import.meta.env.VITE_KOMA_PRINT_RELEASE_PUBLIC_KEY,
  envelope: import.meta.env.VITE_KOMA_PRINT_WINDOWS_RELEASE,
};

export function WindowsPrintDownload({ localAgentIdentified, installedVersion, releaseConfig = config }: {
  localAgentIdentified: boolean;
  installedVersion?: string;
  releaseConfig?: ReleaseConfig;
}) {
  const [release, setRelease] = useState<WindowsPrintRelease | null>(null);
  const [verification, setVerification] = useState<'checking' | 'valid' | 'invalid' | null>(null);
  const verificationGeneration = useRef(0);

  useEffect(() => {
    let active = true;
    setRelease(null);
    setVerification(null);
    verificationGeneration.current++;
    void verifyWindowsPrintRelease(releaseConfig).then(value => { if (active) setRelease(value); });
    return () => { active = false; verificationGeneration.current++; };
  }, [releaseConfig]);

  return (
    <div aria-label="Instalação do KÔMA Print para Windows" className="flex flex-col gap-2 border-t border-koma-border px-3.5 py-3 sm:flex-row sm:items-start sm:justify-between sm:px-5">
      <div className="min-w-0">
        <h5 className="text-sm font-semibold text-koma-foreground">KÔMA Print para Windows</h5>
        <p className="mt-0.5 text-xs leading-relaxed text-koma-muted">
          {localAgentIdentified
            ? `Agente identificado${installedVersion ? ` · versão ${installedVersion}` : ''}. Não reinstale para atualizar uma instalação em uso.`
            : 'Para instalar em um computador Windows, baixe o pacote, extraia os arquivos e abra INSTALAR-KOMA-WINDOWS.cmd.'}
        </p>
        {release ? (
          <details className="mt-1 text-xs text-koma-muted">
            <summary className="cursor-pointer">Versão disponível: {release.version} · verificar integridade</summary>
            <p className="mt-1">Metadados da distribuição assinados e verificados. Confira o SHA-256 do ZIP baixado antes de executar:</p>
            <code className="block break-all text-koma-foreground">{release.sha256}</code>
            <p className="mt-1">Selecione o ZIP baixado para conferir a integridade antes de instalar. O arquivo não sai deste computador.</p>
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
        ) : (
          <p className="mt-1 text-xs font-medium text-koma-muted">Download indisponível: nenhuma versão oficial com metadados assinados foi validada.</p>
        )}
        {localAgentIdentified && <p className="mt-1 text-xs text-koma-muted">Atualização neste aparelho ainda indisponível. A troca segura de versão depende de validação do instalador.</p>}
      </div>
      {release && !localAgentIdentified ? (
        <a href={windowsPrintDownloadUrl(release)} className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl border border-koma-border px-4 text-sm font-semibold text-koma-foreground hover:bg-koma-raised">
          <Download size={16} aria-hidden="true" /> Baixar KÔMA Print para Windows
        </a>
      ) : (
        <button type="button" disabled className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl border border-koma-border px-4 text-sm font-semibold text-koma-muted opacity-60">
          <Download size={16} aria-hidden="true" /> {localAgentIdentified ? 'Atualizar neste aparelho' : 'Baixar KÔMA Print para Windows'}
        </button>
      )}
    </div>
  );
}
