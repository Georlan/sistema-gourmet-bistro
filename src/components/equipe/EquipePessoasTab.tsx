import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import clsx from 'clsx';
import {
  Check,
  Clock3,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  UserPlus,
  UserX,
  Users,
  X,
} from 'lucide-react';
import type { SystemUser } from '../../types';
import { OperationalBanner } from '../shared/OperationalBanner';
import { KomaEmptyState } from '../shared/KomaEmptyState';

import { canonicalRoleSlug, ROLE_META } from './teamRoles';

type TeamFilter = 'todos' | 'ativos' | 'convites';

interface EquipePessoasTabProps {
  users: SystemUser[];
  onCreate: (payload: { nome: string; telefone: string; email: string; cargo: string }) => Promise<void>;
  onResendInvite: (user: SystemUser, email: string) => Promise<void>;
  onUpdateAccess: (user: SystemUser, payload: { cargo?: string; status?: 'ativo' | 'inativo' }) => Promise<void>;
  onRemove: (userId: string, removerCadastro?: boolean) => Promise<void>;
}


const INVITABLE_ROLES = ['garcom', 'atendente', 'caixa', 'cozinha', 'gerente', 'motoboy'] as const;

function normalizeRole(user: SystemUser): string {
  const rawRole = String(user.role || user.cargo || 'garcom').trim().toLowerCase();
  return canonicalRoleSlug(rawRole);
}

function formatPhone(value?: string): string {
  const digits = String(value || '').replace(/\D/g, '');
  if (digits.length === 11) return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
  if (digits.length === 10) return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  return value || 'Contato não informado';
}

function memberStatus(user: SystemUser): 'ativo' | 'pendente' | 'inativo' {
  if (user.status === 'pendente_ativacao') return 'pendente';
  if (user.status === 'ativo' || !user.status) return 'ativo';
  return 'inativo';
}

export function EquipePessoasTab({ users, onCreate, onResendInvite, onUpdateAccess, onRemove }: EquipePessoasTabProps) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<TeamFilter>('todos');
  const [inviteOpen, setInviteOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [busyUserAction, setBusyUserAction] = useState<string | null>(null);
  const [formError, setFormError] = useState('');
  const [nome, setNome] = useState('');
  const [telefone, setTelefone] = useState('');
  const [email, setEmail] = useState('');
  const [inviteEmails, setInviteEmails] = useState<Record<string, string>>({});
  const [cargo, setCargo] = useState<(typeof INVITABLE_ROLES)[number]>('garcom');
  const inviteTriggerRef = useRef<HTMLButtonElement>(null);

  const activeCount = users.filter((user) => memberStatus(user) === 'ativo').length;
  const pendingCount = users.filter((user) => memberStatus(user) === 'pendente').length;
  const roleCount = new Set(users.map(normalizeRole)).size;

  const filteredUsers = useMemo(() => {
    const term = search.trim().toLocaleLowerCase('pt-BR');
    return users
      .filter((user) => {
        const status = memberStatus(user);
        const role = ROLE_META[normalizeRole(user)]?.label || normalizeRole(user);
        const matchesFilter = filter === 'todos'
          || (filter === 'ativos' && status === 'ativo')
          || (filter === 'convites' && status === 'pendente');
        const haystack = `${user.nome} ${user.telefone || ''} ${user.usuario || ''} ${role}`.toLocaleLowerCase('pt-BR');
        return matchesFilter && (!term || haystack.includes(term));
      })
      .sort((a, b) => {
        const statusOrder = { pendente: 0, ativo: 1, inativo: 2 };
        const statusDifference = statusOrder[memberStatus(a)] - statusOrder[memberStatus(b)];
        return statusDifference || a.nome.localeCompare(b.nome, 'pt-BR');
      });
  }, [filter, search, users]);

  const closeInvite = () => {
    if (submitting) return;
    setInviteOpen(false);
    setFormError('');
    requestAnimationFrame(() => inviteTriggerRef.current?.focus());
  };

  useEffect(() => {
    if (!inviteOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeInvite();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inviteOpen, submitting]);

  const handlePhoneChange = (value: string) => {
    const digits = value.replace(/\D/g, '').slice(0, 11);
    if (digits.length <= 2) setTelefone(digits);
    else if (digits.length <= 6) setTelefone(`(${digits.slice(0, 2)}) ${digits.slice(2)}`);
    else if (digits.length <= 10) setTelefone(`(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`);
    else setTelefone(`(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`);
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const cleanName = nome.trim();
    const cleanPhone = telefone.replace(/\D/g, '');
    if (!cleanName || cleanPhone.length < 10) {
      setFormError('Informe o nome e um WhatsApp válido para continuar.');
      return;
    }

    setSubmitting(true);
    setFormError('');
    try {
      await onCreate({ nome: cleanName, telefone: cleanPhone, email: email.trim(), cargo });
      setNome('');
      setTelefone('');
      setEmail('');
      setCargo('garcom');
      setInviteOpen(false);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Não foi possível enviar o convite.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResend = async (user: SystemUser) => {
    if (busyUserAction) return;
    setBusyUserAction(`invite-${user.id}`);
    try {
      await onResendInvite(user, inviteEmails[user.id] ?? user.email ?? '');
    } catch {
      // A tela principal já apresenta a mensagem devolvida pela API.
    } finally {
      setBusyUserAction(null);
    }
  };

  const handleAccessUpdate = async (
    user: SystemUser,
    payload: { cargo?: string; status?: 'ativo' | 'inativo' },
  ) => {
    if (busyUserAction) return;
    setBusyUserAction(`access-${user.id}`);
    try {
      await onUpdateAccess(user, payload);
    } catch {
      // A tela principal já apresenta a mensagem devolvida pela API.
    } finally {
      setBusyUserAction(null);
    }
  };

  const handleRemove = async (userId: string, removerCadastro = false) => {
    if (busyUserAction) return;
    setBusyUserAction(`remove-${userId}`);
    try {
      await onRemove(userId, removerCadastro);
    } catch {
      // A tela principal já apresenta a mensagem devolvida pela API.
    } finally {
      setBusyUserAction(null);
    }
  };

  return (
    <div className="space-y-4 text-left animate-fade-in">
      <OperationalBanner
        id="team-people-title"
        eyebrow="EQUIPE"
        title="Pessoas certas"
        accent="no acesso certo"
        description="Convide a equipe, acompanhe ativações e mantenha cada função fácil de identificar."
        metrics={[
          { label: users.length === 1 ? 'pessoa' : 'pessoas', value: users.length },
          { label: 'acessos ativos', value: activeCount },
          { label: pendingCount === 1 ? 'convite pendente' : 'convites pendentes', value: pendingCount },
          { label: roleCount === 1 ? 'função em uso' : 'funções em uso', value: roleCount },
        ]}
      />

      <section className="rounded-2xl border border-koma-border bg-koma-panel p-2.5 shadow-xs" aria-label="Busca e ações da equipe">
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
          <label className="relative min-w-0 flex-1">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-koma-muted" />
            <span className="sr-only">Buscar pessoa</span>
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Buscar por nome, WhatsApp ou função..."
              className="w-full rounded-xl border border-koma-border bg-koma-input py-2.5 pl-9 pr-3 text-xs text-koma-foreground outline-none transition-colors focus:border-emerald-500"
            />
          </label>
          <div className="grid grid-cols-3 rounded-xl border border-koma-border bg-koma-page p-1 text-[10px] font-bold">
            {([
              ['todos', `Todos ${users.length}`],
              ['ativos', `Ativos ${activeCount}`],
              ['convites', `Convites ${pendingCount}`],
            ] as const).map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => setFilter(value)}
                className={clsx(
                  'rounded-lg px-3 py-2 transition-colors cursor-pointer',
                  filter === value ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300' : 'text-koma-muted hover:text-koma-foreground',
                )}
              >
                {label}
              </button>
            ))}
          </div>
          <button ref={inviteTriggerRef} type="button" onClick={() => setInviteOpen(true)} className="koma-btn-success inline-flex min-h-11 items-center justify-center gap-2 px-4 py-2.5 text-xs font-bold">
            <UserPlus size={15} /> Convidar pessoa
          </button>
        </div>
      </section>

      {filteredUsers.length > 0 ? (
        <section className="grid grid-cols-1 gap-3 xl:grid-cols-2" aria-label="Pessoas da equipe">
          {filteredUsers.map((user) => {
            const role = normalizeRole(user);
            const roleMeta = ROLE_META[role] || { label: role, description: 'Função personalizada da operação.' };
            const status = memberStatus(user);
            const isAdmin = role === 'admin';
            return (
              <article key={user.id} className="rounded-2xl border border-koma-border bg-koma-panel p-4 shadow-xs transition-colors hover:bg-koma-raised/35">
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-500/25 bg-emerald-500/10 font-serif text-sm font-bold text-emerald-800 dark:text-emerald-300">
                    {user.nome.trim().charAt(0).toUpperCase() || 'K'}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h2 className="truncate font-serif text-sm font-bold text-koma-foreground">{user.nome}</h2>
                        <p className="mt-0.5 truncate font-mono text-[10px] text-koma-muted">{formatPhone(user.telefone || user.usuario)}</p>
                      </div>
                      <span className={clsx(
                        'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[9px] font-extrabold uppercase tracking-wide',
                        status === 'ativo' && 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300',
                        status === 'pendente' && 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300',
                        status === 'inativo' && 'border-koma-border bg-koma-raised text-koma-muted',
                      )}>
                        {status === 'ativo' ? <Check size={11} /> : <Clock3 size={11} />}
                        {status === 'ativo' ? 'Acesso ativo' : status === 'pendente' ? 'Aguardando ativação' : 'Inativo'}
                      </span>
                    </div>
                    {status === 'pendente' && (
                      <div className="mt-2 space-y-1">
                        <label className="block text-[10px] text-koma-muted">
                          E-mail do convite
                          <input type="email" aria-label={`E-mail de ${user.nome}`} value={inviteEmails[user.id] ?? user.email ?? ''} onChange={(event) => setInviteEmails((current) => ({ ...current, [user.id]: event.target.value }))} className="mt-1 w-full rounded-lg border border-koma-border bg-koma-input px-2 py-1.5 text-koma-foreground" />
                        </label>
                        <p className="text-[10px] text-koma-muted">
                          {user.convite_email_status === 'entregue' ? 'E-mail entregue. Abra o convite para ativar o acesso.' : user.convite_email_status === 'enviado' ? 'E-mail enviado ao Resend. Confira também o spam.' : user.convite_email_status === 'na_fila' ? 'E-mail na fila de envio.' : user.convite_email_status === 'falhou' ? 'Falha no envio do e-mail. Reenvie o convite.' : 'Informe o e-mail e reenvie o convite.'}
                        </p>
                      </div>
                    )}
                    <div className="mt-3 flex flex-wrap items-end justify-between gap-3 border-t border-koma-border pt-3">
                      <div>
                        {isAdmin ? (
                          <span className="inline-flex items-center gap-1.5 text-[10px] font-bold text-koma-foreground"><ShieldCheck size={13} className="text-emerald-700 dark:text-emerald-400" /> {roleMeta.label}</span>
                        ) : (
                          <label className="inline-flex items-center gap-1.5 text-[10px] font-bold text-koma-foreground">
                            <ShieldCheck size={13} className="text-emerald-700 dark:text-emerald-400" />
                            <span className="sr-only">Função de {user.nome}</span>
                            <select
                              value={role}
                              disabled={Boolean(busyUserAction)}
                              onChange={(event) => void handleAccessUpdate(user, { cargo: event.target.value })}
                              className="rounded-lg border border-koma-border bg-koma-input px-2 py-1.5 text-[10px] font-bold text-koma-foreground outline-none focus:border-emerald-500 disabled:opacity-60"
                            >
                              {INVITABLE_ROLES.map((roleOption) => (
                                <option key={roleOption} value={roleOption}>{ROLE_META[roleOption].label}</option>
                              ))}
                            </select>
                          </label>
                        )}
                        <p className="mt-0.5 text-[9px] text-koma-muted">{roleMeta.description}</p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {status === 'pendente' && (
                          <button type="button" disabled={Boolean(busyUserAction) || !(inviteEmails[user.id] ?? user.email ?? '').trim()} onClick={() => void handleResend(user)} className="koma-btn-secondary inline-flex min-h-11 items-center gap-1.5 px-3 py-2 text-[10px] font-bold disabled:cursor-not-allowed disabled:opacity-60">
                            <Send size={13} /> {busyUserAction === `invite-${user.id}` ? 'Enviando...' : 'Reenviar convite'}
                          </button>
                        )}
                        {!isAdmin && status !== 'inativo' && (
                          <button
                            type="button"
                            disabled={Boolean(busyUserAction)}
                            onClick={() => void handleRemove(user.id)}
                            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl px-2.5 py-2 text-[10px] font-bold text-amber-800 transition-colors hover:bg-amber-500/10 disabled:cursor-not-allowed disabled:opacity-60 dark:text-amber-300"
                            aria-label={`Desativar ${user.nome}`}
                          >
                            <UserX size={13} aria-hidden="true" /> <span>Desativar</span>
                          </button>
                        )}
                        {!isAdmin && (
                          <button
                            type="button"
                            disabled={Boolean(busyUserAction)}
                            onClick={() => void handleRemove(user.id, true)}
                            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl px-2.5 py-2 text-[10px] font-bold text-rose-700 hover:bg-rose-500/10 disabled:opacity-60 dark:text-rose-300"
                            aria-label={`Remover ${user.nome} da equipe`}
                          >
                            <Trash2 size={13} aria-hidden="true" /> Remover da equipe
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </section>
      ) : (
        <KomaEmptyState
          icon={<Users size={24} className="text-koma-muted" />}
          title={users.length === 0 ? 'Sua equipe começa aqui' : 'Nenhuma pessoa encontrada'}
          description={users.length === 0 ? 'Convide a primeira pessoa e escolha a função que define seu acesso.' : 'Ajuste a busca ou os filtros para encontrar outro membro.'}
          action={users.length === 0 ? { label: 'Convidar primeira pessoa', onClick: () => setInviteOpen(true), icon: UserPlus } : undefined}
          variant="panel"
        />
      )}

      {inviteOpen && createPortal(
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-koma-overlay p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) closeInvite(); }}>
          <div role="dialog" aria-modal="true" aria-labelledby="invite-team-title" className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-3xl border border-koma-border bg-koma-dialog p-5 text-left shadow-2xl sm:p-6">
            <div className="flex items-start justify-between gap-3 border-b border-koma-border pb-4">
              <div>
                <p className="text-[9px] font-bold uppercase tracking-[0.2em] text-emerald-700 dark:text-emerald-400">Novo acesso</p>
                <h2 id="invite-team-title" className="mt-1 font-serif text-lg font-bold text-koma-foreground">Convidar para a equipe</h2>
                <p className="mt-1 text-[10px] text-koma-muted">O convite será enviado por e-mail para a pessoa criar sua senha.</p>
              </div>
              <button type="button" onClick={closeInvite} className="rounded-full p-2 text-koma-muted transition-colors hover:bg-koma-raised hover:text-koma-foreground" aria-label="Fechar convite"><X size={17} /></button>
            </div>

            <form onSubmit={handleSubmit} className="mt-5 space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1.5">
                  <span className="text-[9px] font-bold uppercase tracking-wider text-koma-muted">Nome completo</span>
                  <input autoFocus required value={nome} onChange={(event) => setNome(event.target.value)} placeholder="Ex.: Pedro Henrique" className="w-full rounded-xl border border-koma-border bg-koma-input px-3.5 py-2.5 text-xs text-koma-foreground outline-none focus:border-emerald-500" />
                </label>
                <label className="space-y-1.5">
                  <span className="text-[9px] font-bold uppercase tracking-wider text-koma-muted">WhatsApp</span>
                  <input required inputMode="tel" value={telefone} onChange={(event) => handlePhoneChange(event.target.value)} placeholder="(81) 99999-9999" className="w-full rounded-xl border border-koma-border bg-koma-input px-3.5 py-2.5 font-mono text-xs text-koma-foreground outline-none focus:border-emerald-500" />
                </label>
              </div>

              <label className="block space-y-1.5">
                <span className="text-[9px] font-bold uppercase tracking-wider text-koma-muted">E-mail</span>
                <input required type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="pessoa@exemplo.com" className="w-full rounded-xl border border-koma-border bg-koma-input px-3.5 py-2.5 text-xs text-koma-foreground" />
              </label>

              <fieldset>
                <legend className="mb-2 text-[9px] font-bold uppercase tracking-wider text-koma-muted">O que essa pessoa fará?</legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  {INVITABLE_ROLES.map((role) => {
                    const meta = ROLE_META[role];
                    const selected = cargo === role;
                    return (
                      <button key={role} type="button" onClick={() => setCargo(role)} className={clsx('rounded-2xl border p-3 text-left transition-colors', selected ? 'border-emerald-500 bg-emerald-500/10' : 'border-koma-border bg-koma-panel hover:bg-koma-raised')}>
                        <span className="flex items-center justify-between gap-2 text-xs font-bold text-koma-foreground">{meta.label}{selected && <Check size={14} className="text-emerald-700 dark:text-emerald-400" />}</span>
                        <span className="mt-1 block text-[9px] leading-relaxed text-koma-muted">{meta.description}</span>
                      </button>
                    );
                  })}
                </div>
              </fieldset>

              {formError && <p role="alert" className="rounded-xl border border-rose-500/25 bg-rose-500/10 px-3 py-2.5 text-[10px] font-medium text-rose-700 dark:text-rose-300">{formError}</p>}

              <div className="grid grid-cols-2 gap-2 border-t border-koma-border pt-4">
                <button type="button" onClick={closeInvite} className="koma-btn-secondary px-4 py-2.5 text-xs font-bold">Cancelar</button>
                <button type="submit" disabled={submitting} className="koma-btn-success inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-bold disabled:cursor-not-allowed disabled:opacity-60">
                  <Send size={14} /> {submitting ? 'Enviando...' : 'Cadastrar e enviar e-mail'}
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
