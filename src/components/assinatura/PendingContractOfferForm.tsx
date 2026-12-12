import React, { useEffect, useMemo, useRef, useState } from 'react';
import { API_BASE_URL } from '../../config/api';
import {
  LEGAL_SOURCE_BLOB_SHA,
  LEGAL_SOURCE_COMMIT,
  contractLegalBundle,
} from '../../legal/legalEvidence';
import { LEGAL_VERSION } from '../../legal/legalContent';
import { isValidCpf, taxIdKind } from '../../legal/taxId';

export type PendingContractOfferData = {
  required: boolean;
  plan: string;
  planLabel: string;
  billingCycle: 'mensal' | 'anual' | string;
  expectedAmount: string;
  isFounder?: boolean;
  trialEnded?: boolean;
  trialDays?: number;
  paymentMethodType?: string;
  billingDueDay?: number | null;
  nextDueAt?: string | null;
  canAccept: boolean;
  blockedReason?: string | null;
  prefill?: {
    restaurantName?: string;
    contractingPartyName?: string;
    representativeName?: string;
    email?: string;
    phone?: string;
  };
};

type Props = {
  token: string;
  pendingOffer: PendingContractOfferData;
  onAccepted: (message: string) => Promise<void> | void;
};

export default function PendingContractOfferForm({ token, pendingOffer, onAccepted }: Props) {
  const [offerPartyName, setOfferPartyName] = useState(pendingOffer.prefill?.contractingPartyName || '');
  const [offerTaxId, setOfferTaxId] = useState('');
  const [offerEmail, setOfferEmail] = useState(pendingOffer.prefill?.email || '');
  const [offerPhone, setOfferPhone] = useState(pendingOffer.prefill?.phone || '');
  const [offerSameRep, setOfferSameRep] = useState(true);
  const [offerRepName, setOfferRepName] = useState(pendingOffer.prefill?.representativeName || '');
  const [offerRepCpf, setOfferRepCpf] = useState('');
  const [offerPowers, setOfferPowers] = useState(false);
  const [offerBusy, setOfferBusy] = useState(false);
  const [offerError, setOfferError] = useState('');
  const submitInFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const dirtyRef = useRef({ partyName: false, email: false, phone: false, repName: false });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!dirtyRef.current.partyName && pendingOffer.prefill?.contractingPartyName) {
      setOfferPartyName(prev => prev || pendingOffer.prefill?.contractingPartyName || '');
    }
    if (!dirtyRef.current.email && pendingOffer.prefill?.email) {
      setOfferEmail(prev => prev || pendingOffer.prefill?.email || '');
    }
    if (!dirtyRef.current.phone && pendingOffer.prefill?.phone) {
      setOfferPhone(prev => prev || pendingOffer.prefill?.phone || '');
    }
    if (!dirtyRef.current.repName && pendingOffer.prefill?.representativeName) {
      setOfferRepName(prev => prev || pendingOffer.prefill?.representativeName || '');
    }
  }, [
    pendingOffer.prefill?.contractingPartyName,
    pendingOffer.prefill?.email,
    pendingOffer.prefill?.phone,
    pendingOffer.prefill?.representativeName,
  ]);

  const legalDocs = useMemo(() => contractLegalBundle(), []);
  const offerTaxKind = taxIdKind(offerTaxId);

  useEffect(() => {
    if (offerTaxKind === 'cpf') setOfferSameRep(true);
    else if (offerTaxKind === 'cnpj') setOfferSameRep(false);
  }, [offerTaxKind]);

  const emailField = useRef<HTMLInputElement>(null);
  const [emailValid, setEmailValid] = useState(false);
  useEffect(() => {
    setEmailValid(Boolean(emailField.current?.validity.valid));
  }, [offerEmail]);

  const useSame = offerSameRep && offerTaxKind === 'cpf';
  const finalRepName = useSame ? offerPartyName.trim() : offerRepName.trim();
  const finalRepCpf = useSame ? offerTaxId.trim() : offerRepCpf.trim();
  const ready = Boolean(token && pendingOffer.canAccept && offerPartyName.trim() && offerTaxKind
    && emailValid && offerEmail.trim() && offerPhone.trim() && finalRepName && isValidCpf(finalRepCpf) && offerPowers);

  const submitSelfContractAccept = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || offerBusy || submitInFlightRef.current) return;
    setOfferError('');
    if (offerTaxKind === null) {
      setOfferError('Informe um CPF ou CNPJ válido.');
      return;
    }
    if (!finalRepName || !isValidCpf(finalRepCpf)) {
      setOfferError('Informe o nome e o CPF válido do responsável legal.');
      return;
    }
    if (!offerPowers) {
      setOfferError('Confirme a declaração de poderes e aceite os documentos.');
      return;
    }
    if (!ready) return;
    submitInFlightRef.current = true;
    setOfferBusy(true);
    try {
      const requestId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}-0000-4000-8000-000000000000`;
      const response = await fetch(`${API_BASE_URL}/api/contracts/self-accept`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          request_id: requestId,
          contracting_party_name: offerPartyName.trim(),
          contracting_party_tax_id: offerTaxId.trim(),
          restaurant_name: pendingOffer.prefill?.restaurantName || 'Restaurante',
          representative_name: finalRepName,
          representative_tax_id: finalRepCpf,
          representative_role: 'Proprietário',
          email: offerEmail.trim(),
          phone: offerPhone.trim(),
          plan: pendingOffer.plan,
          billing_cycle: pendingOffer.billingCycle === 'anual' ? 'anual' : 'mensal',
          payment_method_type: 'pix',
          powers_declared: true,
          legal_version: LEGAL_VERSION,
          legal_source_commit: LEGAL_SOURCE_COMMIT,
          legal_source_blob_sha: LEGAL_SOURCE_BLOB_SHA,
          documents: legalDocs,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(typeof data?.detail === 'string' ? data.detail : 'Não foi possível registrar o aceite.');
      }
      await onAccepted(data.message || `Contrato aceito (${data.protocol}).`);
    } catch (err) {
      if (mountedRef.current) {
        setOfferError(err instanceof Error ? err.message : 'Erro ao confirmar aceite contratual.');
      }
    } finally {
      submitInFlightRef.current = false;
      if (mountedRef.current) setOfferBusy(false);
    }
  };

  return (
    <form onSubmit={e => void submitSelfContractAccept(e)} className="min-h-[41rem] sm:min-h-[31rem] space-y-3 border-t border-amber-500/20 pt-3 text-xs">
      <div className="space-y-1.5">
        {Object.entries(legalDocs).map(([docKey, doc]) => (
          <details key={docKey} className="rounded-lg border border-koma-border bg-koma-page px-3 py-2">
            <summary className="cursor-pointer font-semibold flex items-center justify-between">
              <span>{doc.title} (v{LEGAL_VERSION})</span>
              <span className="text-[10px] text-koma-muted">Ler documento</span>
            </summary>
            <p className="mt-2 whitespace-pre-line text-[11px] leading-relaxed text-koma-muted max-h-40 overflow-y-auto">
              {(doc.sections || [])
                .map(s => {
                  const lines = [
                    ...(s.paragraphs || []),
                    ...(s.bullets || []).map(b => `• ${b}`),
                  ];
                  return [s.title, ...lines].filter(Boolean).join('\n');
                })
                .join('\n\n')}
            </p>
          </details>
        ))}
      </div>
      <div className="grid gap-2.5 sm:grid-cols-2">
        <label className="block">
          <span className="block text-koma-muted mb-1">Nome completo ou Razão Social</span>
          <input type="text" required value={offerPartyName} onChange={e => { dirtyRef.current.partyName = true; setOfferPartyName(e.target.value); }} className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-page px-3" />
        </label>
        <label className="block">
          <span className="block text-koma-muted mb-1">CPF ou CNPJ</span>
          <input type="text" required value={offerTaxId} onChange={e => setOfferTaxId(e.target.value)} placeholder="Somente números" className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-page px-3" />
        </label>
        <label className="block">
          <span className="block text-koma-muted mb-1">E-mail</span>
          <input ref={emailField} type="email" required value={offerEmail} onChange={e => { dirtyRef.current.email = true; setOfferEmail(e.target.value); }} className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-page px-3" />
        </label>
        <label className="block">
          <span className="block text-koma-muted mb-1">WhatsApp</span>
          <input type="tel" required value={offerPhone} onChange={e => { dirtyRef.current.phone = true; setOfferPhone(e.target.value); }} className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-page px-3" />
        </label>
      </div>
      {offerTaxKind === 'cpf' && (
        <label className="flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={offerSameRep} onChange={e => setOfferSameRep(e.target.checked)} />
          <span>Sou o(a) próprio(a) responsável legal pelo restaurante</span>
        </label>
      )}
      {(!offerSameRep || offerTaxKind === 'cnpj') && (
        <div className="grid gap-2.5 sm:grid-cols-2">
          <label className="block">
            <span className="block text-koma-muted mb-1">Nome do representante legal</span>
            <input type="text" required value={offerRepName} onChange={e => { dirtyRef.current.repName = true; setOfferRepName(e.target.value); }} className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-page px-3" />
          </label>
          <label className="block">
            <span className="block text-koma-muted mb-1">CPF do representante</span>
            <input type="text" required value={offerRepCpf} onChange={e => setOfferRepCpf(e.target.value)} className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-page px-3" />
          </label>
        </div>
      )}
      <label className="flex items-start gap-2 cursor-pointer">
        <input type="checkbox" checked={offerPowers} onChange={e => setOfferPowers(e.target.checked)} className="mt-0.5" />
        <span>Declaro ter poderes para representar o restaurante e aceito integralmente os Termos de Uso, Condições Comerciais, DPA e Política de Privacidade.</span>
      </label>
      {offerTaxId && !offerTaxKind && <p role="status" className="text-koma-muted">Confira o CPF ou CNPJ informado.</p>}
      {!useSame && offerRepCpf && !isValidCpf(offerRepCpf) && <p role="status" className="text-koma-muted">Confira o CPF do responsável.</p>}
      {offerEmail && !emailValid && <p role="status" className="text-koma-muted">Confira o e-mail informado.</p>}
      {offerError && <p className="text-rose-500 font-semibold">{offerError}</p>}
      <button type="submit" disabled={!ready || offerBusy} className="min-h-11 rounded-xl koma-btn-success px-4 text-xs font-bold uppercase tracking-wider cursor-pointer disabled:opacity-50">
        {offerBusy ? 'Registrando aceite…' : 'Confirmar aceite contratual'}
      </button>
    </form>
  );
}
