import { useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import {
  ArrowRight,
  Check,
  KeyRound,
  Link2,
  Mail,
  Search,
  ShieldCheck,
  Trash2,
  UserPlus,
  UserX,
} from 'lucide-react';
import type { SystemUser } from '../../../types';
import { KomaEmptyState } from '../../shared/KomaEmptyState';
import { OperationalBanner } from '../../shared/OperationalBanner';
import { canonicalRoleSlug, ROLE_META } from '../../equipe/teamRoles';

export interface CourierPerson {
  id: number | string;
  nome: string;
  telefone: string;
  ativo: boolean;
  usuario_id?: string | null;
}

interface EquipeEntregadoresTabProps {
  motoboys: CourierPerson[];
  motoboysLoadState: 'idle' | 'loading' | 'loaded' | 'error';
  systemUsers: SystemUser[];
  hasCourierApp: boolean;
  novoMotoboyNome: string;
  novoMotoboyTelefone: string;
  setNewMotoboyNome: (value: string) => void;
  setNewMotoboyTelefone: (value: string) => void;
  onAddMotoboy: (event: React.FormEvent, nome: string, telefone: string) => Promise<void>;
  onCreateWithInvite: (payload: { nome: string; telefone: string; email: string; cargo: string }) => Promise<void>;
  onGenerateCourierLink: (motoboyId: string) => Promise<void>;
  onRevokeCourierAccess: (motoboyId: string) => Promise<void>;
  onReactivateCourier: (courier: CourierPerson) => Promise<void>;
  onUpdateAccess: (user: SystemUser, payload: { cargo?: string; status?: 'ativo' | 'inativo' }) => Promise<void>;
  onResendInvite: (user: SystemUser, email: string) => Promise<void>;
  onRemoveUser: (userId: string, removerCadastro?: boolean) => Promise<void>;
  onRetryLoad: () => void;
  onOpenDeliveriesOperation: () => void;
}

type CourierFilter = 'todos' | 'ativos' | 'inativos';

const ASSIGNABLE_ROLES = ['motoboy', 'garcom', 'atendente', 'caixa', 'gerente'] as const;

function formatPhone(value?: string): string {
  const digits = String(value || '').replace(/\D/g, '');
  if (digits.length === 11) return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
  if (digits.length === 10) return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  return value || 'Telefone não informado';
}

export function EquipeEntregadoresTab({
  motoboys,
  motoboysLoadState,
  systemUsers,
  hasCourierApp,
  novoMotoboyNome,
  novoMotoboyTelefone,
  setNewMotoboyNome,
  setNewMotoboyTelefone,
  onAddMotoboy,
  onCreateWithInvite,
  onGenerateCourierLink,
  onRevokeCourierAccess,
  onReactivateCourier,
  onUpdateAccess,
  onResendInvite,
  onRemoveUser,
  onRetryLoad,
  onOpenDeliveriesOperation,
}: EquipeEntregadoresTabProps) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<CourierFilter>('todos');
  const [inviteEmail, setInviteEmail] = useState('');
  const [rowInviteEmails, setRowInviteEmails] = useState<Record<string, string>>({});
  const [pendingIds, setPendingIds] = useState<Set<string>>(() => new Set());
  const pendingIdsRef = useRef<Set<string>>(new Set());
  const [addingCourier, setAddingCourier] = useState(false);
  const addingCourierRef = useRef(false);
  const [formError, setFormError] = useState('');

  const usersById = useMemo(() => {
    const map = new Map<string, SystemUser>();
    for (const user of systemUsers) {
      map.set(String(user.id), user);
    }
    return map;
  }, [systemUsers]);

  const activeCount = motoboys.filter((courier) => courier.ativo).length;
  const inactiveCount = motoboys.length - activeCount;

  const filteredCouriers = useMemo(() => {
    const term = search.trim().toLocaleLowerCase('pt-BR');
    return motoboys
      .filter((courier) => {
        if (filter === 'ativos' && !courier.ativo) return false;
        if (filter === 'inativos' && courier.ativo) return false;
        if (!term) return true;
        const linked = courier.usuario_id ? usersById.get(String(courier.usuario_id)) : undefined;
        const haystack = `${courier.nome} ${courier.telefone} ${linked?.email || ''} ${linked?.usuario || ''}`.toLocaleLowerCase('pt-BR');
        return haystack.includes(term);
      })
      .sort((a, b) => Number(b.ativo) - Number(a.ativo) || a.nome.localeCompare(b.nome, 'pt-BR'));
  }, [filter, motoboys, search, usersById]);

  const runCourierAction = async (key: string, action: () => Promise<unknown>) => {
    if (pendingIdsRef.current.has(key)) return;
    const next = new Set(pendingIdsRef.current);
    next.add(key);
    pendingIdsRef.current = next;
    setPendingIds(next);
    try {
      await action();
    } catch {
      // Handlers já notificam o erro operacional via toast.
    } finally {
      const done = new Set(pendingIdsRef.current);
      done.delete(key);
      pendingIdsRef.current = done;
      setPendingIds(done);
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (addingCourierRef.current) return;
    const cleanName = novoMotoboyNome.trim();
    const cleanDigits = novoMotoboyTelefone.replace(/\D/g, '');
    const cleanEmail = inviteEmail.trim();
    if (!cleanName || cleanDigits.length < 10) {
      setFormError('Informe o nome e um telefone válido com DDD.');
      return;
    }
    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setFormError('Informe um e-mail válido para enviar convite ou deixe em branco.');
      return;
    }

    setFormError('');
    addingCourierRef.current = true;
    setAddingCourier(true);
    try {
      if (cleanEmail) {
        await onCreateWithInvite({
          nome: cleanName,
          telefone: cleanDigits,
          email: cleanEmail,
          cargo: 'motoboy',
        });
        setNewMotoboyNome('');
        setNewMotoboyTelefone('');
        setInviteEmail('');
      } else {
        await onAddMotoboy(event, cleanName, novoMotoboyTelefone);
      }
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Não foi possível cadastrar o entregador.');
    } finally {
      addingCourierRef.current = false;
      setAddingCourier(false);
    }
  };

  return (
    <div id="team-couriers-workspace" className="space-y-4 text-left animate-fade-in">
      <OperationalBanner
        id="team-couriers-title"
        eyebrow="EQUIPE"
        title="Entregadores"
        accent="cadastro e acessos"
        description={
          hasCourierApp
            ? 'Cadastre entregadores, gere ou revogue links do App do Entregador e ajuste permissões por pessoa.'
            : 'Cadastre os entregadores da operação; atribuição e despacho continuam disponíveis sem o App do Entregador.'
        }
        metrics={[
          { label: motoboys.length === 1 ? 'entregador' : 'entregadores', value: motoboys.length },
          { label: activeCount === 1 ? 'ativo' : 'ativos', value: activeCount },
          { label: inactiveCount === 1 ? 'inativo' : 'inativos', value: inactiveCount },
          { label: 'App do Entregador', value: hasCourierApp ? 'Liberado' : 'Fora do plano' },
        ]}
      />

      <section className="rounded-2xl border border-koma-border bg-koma-panel p-3 shadow-xs" aria-label="Busca, filtros e atalho operacional de entregadores">
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
          <label className="relative min-w-0 flex-1">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-koma-muted" />
            <span className="sr-only">Buscar entregador</span>
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Buscar entregador por nome, telefone ou e-mail..."
              className="w-full min-h-11 rounded-xl border border-koma-border bg-koma-input py-2.5 pl-9 pr-3 text-xs text-koma-foreground outline-none transition-colors focus:border-emerald-500"
            />
          </label>
          <div className="grid grid-cols-3 rounded-xl border border-koma-border bg-koma-page p-1 text-[11px] font-bold" style={{ fontVariantNumeric: 'tabular-nums' }}>
            {([
              ['todos', `Todos ${motoboys.length}`],
              ['ativos', `Ativos ${activeCount}`],
              ['inativos', `Inativos ${inactiveCount}`],
            ] as const).map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => setFilter(value)}
                className={clsx(
                  'min-h-11 rounded-lg px-3 py-2 transition-colors cursor-pointer',
                  filter === value ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300' : 'text-koma-muted hover:text-koma-foreground',
                )}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={onOpenDeliveriesOperation}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-koma-border bg-koma-card px-4 py-2 text-xs font-bold text-koma-foreground transition-colors hover:bg-koma-raised cursor-pointer"
          >
            <span>Abrir operação de entregas</span>
            <ArrowRight size={14} aria-hidden="true" />
          </button>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
        <section className="space-y-3" aria-label="Lista de entregadores">
          {!hasCourierApp && (
            <p className="rounded-2xl border border-koma-border bg-koma-panel px-4 py-3 text-xs text-koma-muted">
              App do Entregador indisponível neste plano; atribuição e despacho continuam disponíveis sem o App do Entregador em Vendas → Entregas.
            </p>
          )}
          {(motoboysLoadState === 'idle' || motoboysLoadState === 'loading') && motoboys.length === 0 ? (
            <div role="status" className="rounded-2xl border border-koma-border bg-koma-panel p-6 text-sm text-koma-muted">
              Sincronizando entregadores...
            </div>
          ) : motoboysLoadState === 'error' ? (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-koma-warning-border bg-koma-warning-bg p-4 text-sm text-koma-warning-text">
              <span>Não foi possível confirmar a lista de entregadores.</span>
              <button
                type="button"
                onClick={onRetryLoad}
                className="min-h-11 rounded-xl border border-koma-border bg-koma-card px-3 py-2 text-xs font-bold text-koma-foreground cursor-pointer"
              >
                Tentar novamente
              </button>
            </div>
          ) : filteredCouriers.length === 0 ? (
            <KomaEmptyState
              title={motoboys.length === 0 ? 'Nenhum entregador cadastrado' : 'Nenhum entregador encontrado'}
              description={
                motoboys.length === 0
                  ? 'Cadastre um entregador ao lado para atribuir pedidos em Vendas → Entregas.'
                  : 'Ajuste o filtro ou a busca para localizar o entregador.'
              }
            />
          ) : (
            <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
              {filteredCouriers.map((motoboy) => {
                const courierKey = String(motoboy.id);
                const busy = pendingIds.has(courierKey);
                const linkedUser = motoboy.usuario_id ? usersById.get(String(motoboy.usuario_id)) : undefined;
                const linkedRole = linkedUser ? canonicalRoleSlug(String(linkedUser.role || linkedUser.cargo || 'motoboy').toLowerCase()) : 'motoboy';
                const isPendingInvite = linkedUser?.status === 'pendente_ativacao';
                const currentInviteEmail = rowInviteEmails[courierKey] ?? linkedUser?.email ?? '';

                return (
                  <article key={motoboy.id} className="rounded-2xl border border-koma-border bg-koma-panel p-4 shadow-xs space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="truncate font-serif text-sm font-bold text-koma-foreground">{motoboy.nome}</h3>
                        <p className="mt-0.5 font-mono text-xs text-koma-muted">{formatPhone(motoboy.telefone)}</p>
                        {linkedUser?.email && (
                          <p className="mt-0.5 truncate text-xs text-koma-muted">{linkedUser.email}</p>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={clsx(
                            'rounded-lg px-2 py-1 text-[11px] font-bold uppercase',
                            motoboy.ativo
                              ? 'bg-koma-success-bg text-koma-success-text'
                              : 'bg-koma-danger-bg text-koma-danger-text',
                          )}
                        >
                          {motoboy.ativo ? 'Ativo' : 'Inativo'}
                        </span>
                        {isPendingInvite && (
                          <span className="rounded-lg bg-koma-warning-bg px-2 py-1 text-[11px] font-bold text-koma-warning-text">
                            Convite pendente
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="rounded-xl border border-koma-border bg-koma-card/60 p-3 text-xs text-koma-secondary space-y-2">
                      <div className="flex items-center gap-1.5 font-semibold text-koma-foreground">
                        <ShieldCheck size={14} className="text-koma-accent shrink-0" aria-hidden="true" />
                        <span>Permissões da pessoa</span>
                      </div>
                      <p className="text-koma-muted">
                        {ROLE_META[linkedRole]?.permissionDescription || 'Acompanha somente as entregas atribuídas a si.'}
                      </p>
                      {linkedUser && (
                        <label className="flex flex-col gap-1 pt-1">
                          <span className="text-[11px] font-semibold text-koma-secondary">Cargo e acesso no painel</span>
                          <select
                            aria-label={`Função de ${motoboy.nome}`}
                            disabled={busy}
                            value={linkedRole}
                            onChange={(event) => {
                              const nextRole = event.target.value;
                              if (nextRole !== linkedRole) {
                                void runCourierAction(courierKey, () => onUpdateAccess(linkedUser, { cargo: nextRole }));
                              }
                            }}
                            className="min-h-11 rounded-xl border border-koma-border bg-koma-input px-3 text-xs font-semibold text-koma-foreground outline-none focus:border-emerald-500 disabled:opacity-60"
                          >
                            {ASSIGNABLE_ROLES.map((roleSlug) => (
                              <option key={roleSlug} value={roleSlug}>
                                {ROLE_META[roleSlug]?.label || roleSlug}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                    </div>

                    {hasCourierApp && motoboy.ativo && (
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void runCourierAction(courierKey, () => onGenerateCourierLink(courierKey))}
                          className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-koma-border bg-koma-card px-3 py-2 text-xs font-bold text-koma-success-text hover:bg-koma-raised disabled:opacity-50 cursor-pointer"
                          title="Copiar link de acesso ao App do Entregador"
                        >
                          <Link2 size={14} aria-hidden="true" />
                          <span>Copiar link</span>
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void runCourierAction(courierKey, () => onRevokeCourierAccess(courierKey))}
                          className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-koma-danger-border bg-koma-danger-bg px-3 py-2 text-xs font-bold text-koma-danger-text hover:opacity-90 disabled:opacity-50 cursor-pointer"
                        >
                          <KeyRound size={14} aria-hidden="true" />
                          <span>Revogar acesso</span>
                        </button>
                      </div>
                    )}

                    {linkedUser && (
                      <div className="space-y-2 border-t border-koma-border pt-2.5">
                        <div className="flex flex-col gap-2 sm:flex-row">
                          <label className="min-w-0 flex-1">
                            <span className="sr-only">E-mail de convite para {motoboy.nome}</span>
                            <input
                              type="email"
                              disabled={busy}
                              value={currentInviteEmail}
                              onChange={(event) => setRowInviteEmails((current) => ({ ...current, [courierKey]: event.target.value }))}
                              placeholder="E-mail para enviar convite..."
                              className="w-full min-h-11 rounded-xl border border-koma-border bg-koma-input px-3 text-xs text-koma-foreground outline-none focus:border-emerald-500 disabled:opacity-60"
                            />
                          </label>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void runCourierAction(courierKey, () => onResendInvite(linkedUser, currentInviteEmail))}
                            className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-koma-border bg-koma-card px-3 py-2 text-xs font-semibold text-koma-foreground hover:bg-koma-raised disabled:opacity-50 cursor-pointer"
                          >
                            <Mail size={14} aria-hidden="true" />
                            <span>{isPendingInvite ? 'Reenviar convite' : 'Enviar convite'}</span>
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap gap-2 border-t border-koma-border pt-2.5">
                      {motoboy.ativo ? (
                        linkedUser && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void runCourierAction(courierKey, () => onUpdateAccess(linkedUser, { status: 'inativo' }))}
                            className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-koma-border bg-koma-card px-3 py-2 text-xs font-semibold text-koma-secondary hover:bg-koma-raised disabled:opacity-50 cursor-pointer"
                          >
                            <UserX size={14} aria-hidden="true" />
                            <span>Desativar</span>
                          </button>
                        )
                      ) : (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void runCourierAction(courierKey, () => onReactivateCourier(motoboy))}
                          className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-koma-success-border bg-koma-success-bg px-3 py-2 text-xs font-bold text-koma-success-text hover:opacity-90 disabled:opacity-50 cursor-pointer"
                        >
                          <Check size={14} aria-hidden="true" />
                          <span>Ativar</span>
                        </button>
                      )}
                      {linkedUser && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void runCourierAction(courierKey, () => onRemoveUser(linkedUser.id, true))}
                          aria-label={`Remover ${motoboy.nome} da equipe`}
                          className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-koma-danger-border bg-koma-danger-bg px-3 py-2 text-xs font-bold text-koma-danger-text hover:opacity-90 disabled:opacity-50 cursor-pointer"
                        >
                          <Trash2 size={14} aria-hidden="true" />
                          <span>Remover</span>
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        <form
          onSubmit={(event) => void handleSubmit(event)}
          className="rounded-2xl border border-koma-border bg-koma-panel p-4 shadow-xs space-y-3"
          aria-label="Novo entregador"
        >
          <div className="flex items-center gap-2">
            <UserPlus size={16} className="text-koma-accent shrink-0" aria-hidden="true" />
            <h3 className="font-serif text-sm font-bold text-koma-foreground">Novo entregador</h3>
          </div>
          <p className="text-xs text-koma-muted">
            Informe nome e telefone para cadastro imediato. Se informar e-mail, enviaremos também o convite de acesso.
          </p>

          <label className="block space-y-1">
            <span className="text-xs font-semibold text-koma-secondary">Nome</span>
            <input
              type="text"
              required
              disabled={addingCourier}
              placeholder="Nome do entregador"
              value={novoMotoboyNome}
              onChange={(event) => setNewMotoboyNome(event.target.value)}
              className="w-full min-h-11 rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-xs text-koma-foreground outline-none focus:border-emerald-500 disabled:opacity-60"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-semibold text-koma-secondary">Telefone</span>
            <input
              type="text"
              required
              disabled={addingCourier}
              placeholder="(85) 99999-0000"
              value={novoMotoboyTelefone}
              onChange={(event) => setNewMotoboyTelefone(event.target.value)}
              className="w-full min-h-11 rounded-xl border border-koma-border bg-koma-input px-3 py-2 font-mono text-xs text-koma-foreground outline-none focus:border-emerald-500 disabled:opacity-60"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-semibold text-koma-secondary">E-mail (opcional para convite)</span>
            <input
              type="email"
              disabled={addingCourier}
              placeholder="entregador@exemplo.com"
              value={inviteEmail}
              onChange={(event) => setInviteEmail(event.target.value)}
              className="w-full min-h-11 rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-xs text-koma-foreground outline-none focus:border-emerald-500 disabled:opacity-60"
            />
          </label>

          {formError && (
            <p role="alert" className="rounded-xl border border-koma-danger-border bg-koma-danger-bg px-3 py-2 text-xs text-koma-danger-text">
              {formError}
            </p>
          )}

          <button
            type="submit"
            disabled={addingCourier}
            className="w-full min-h-11 rounded-xl bg-[var(--koma-action-bg)] hover:bg-[var(--koma-action-hover)] py-2 text-xs font-bold uppercase tracking-wider text-[var(--koma-action-text)] disabled:opacity-50 cursor-pointer"
          >
            {addingCourier ? 'Cadastrando...' : 'Adicionar entregador'}
          </button>
        </form>
      </div>
    </div>
  );
}
