import React from "react";
import { CheckCircle2, X } from "lucide-react";
import "./menuNotice.css";

type NoticeProps = { simulation: true } | { simulation?: false; notice: string; onDismiss: () => void };

export default function MenuNotice(props: NoticeProps) {
  if (!("notice" in props)) return (
    <div className="km-sim-pill" aria-label="Modo simulação local ativo">
      <span className="km-sim-pill__dot" aria-hidden="true" />
      <span>Simulação local</span>
    </div>
  );
  const { notice, onDismiss } = props;
  return (
    <div className="km-toast-wrap" role="status" aria-live="polite">
      <div className="km-toast" key={notice}>
        <span className="km-toast__icon" aria-hidden="true">
          <CheckCircle2 className="h-4 w-4" />
        </span>
        <span className="km-toast__text">{notice}</span>
        <button
          type="button"
          className="km-toast__close"
          aria-label="Fechar aviso"
          onClick={onDismiss}
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
