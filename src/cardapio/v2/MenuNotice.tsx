import React from "react";
import { CheckCircle2, X } from "lucide-react";

type NoticeProps = { simulation: true } | { notice: string; onDismiss: () => void };

const surface = {
  top: "calc(12px + env(safe-area-inset-top))",
  background: "var(--km-dialog, #141c18)",
  color: "var(--km-ink, #f7faf8)",
};

export default function MenuNotice(props: NoticeProps) {
  if ("simulation" in props) return (
    <div className="km-sim-pill fixed left-3 z-40 pointer-events-none rounded-full px-3 py-1 text-xs shadow-md"
      style={surface} aria-label="Modo simulação local ativo">
      Simulação local
    </div>
  );
  return (
    <div className="km-toast-wrap fixed left-1/2 -translate-x-1/2 flex items-center gap-2 rounded-2xl pl-3 pr-1 py-1 shadow-lg"
      style={{ ...surface, width: "min(380px, 100vw - 24px)", zIndex: 62 }} role="status" aria-live="polite">
      <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 text-sm font-semibold">{props.notice}</span>
      <button type="button" className="km-icon-btn" aria-label="Fechar aviso" onClick={props.onDismiss}>
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
