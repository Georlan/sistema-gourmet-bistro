import { useActionDialog, userMessage } from '../../shared/useActionDialog';
import { snapshotFetch as fetch } from '../../../utils/snapshotFetch';
import { useEffect, useRef, useState } from 'react';
import { SystemUser } from '../../../types';
import { EquipeCargosTab } from '../../equipe/EquipeCargosTab';
import { EquipePessoasTab } from '../../equipe/EquipePessoasTab';
import { EquipeEntregadoresTab, type CourierPerson } from './EquipeEntregadoresTab';
import type { CashierNotice } from '../cashierContracts';

interface Props {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  activeTab: string;
  activeSubTab: string;
  setActiveSubTab: (tab: string) => void;
  showToast: CashierNotice;
  motoboys?: CourierPerson[];
  motoboysLoadState?: 'idle' | 'loading' | 'loaded' | 'error';
  hasCourierApp?: boolean;
  novoMotoboyNome?: string;
  novoMotoboyTelefone?: string;
  setNewMotoboyNome?: (value: string) => void;
  setNewMotoboyTelefone?: (value: string) => void;
  onAddMotoboy?: (event: React.FormEvent, nome: string, telefone: string) => Promise<void>;
  onGenerateCourierLink?: (motoboyId: string) => Promise<void>;
  onRevokeCourierAccess?: (motoboyId: string) => Promise<void>;
  onRefreshMotoboys?: () => Promise<void>;
  onOpenDeliveriesOperation?: () => void;
}

export default function CashierTeam({
  apiBaseUrl,
  authHeaders,
  activeTab,
  activeSubTab,
  showToast,
  motoboys = [],
  motoboysLoadState = 'loaded',
  hasCourierApp = false,
  novoMotoboyNome = '',
  novoMotoboyTelefone = '',
  setNewMotoboyNome = () => {},
  setNewMotoboyTelefone = () => {},
  onAddMotoboy = async () => {},
  onGenerateCourierLink = async () => {},
  onRevokeCourierAccess = async () => {},
  onRefreshMotoboys = async () => {},
  onOpenDeliveriesOperation = () => {},
}: Props) {
  const actionDialog = useActionDialog(authHeaders.Authorization);
  const [systemUsers, setSystemUsers] = useState<SystemUser[]>([]);

  const systemUsersRequestRef = useRef<Promise<void> | null>(null);

  const fetchSystemUsers = (): Promise<void> => {
    if (systemUsersRequestRef.current) return systemUsersRequestRef.current;
    const request = (async () => {
      try {
        const res = await fetch(`${apiBaseUrl}/caixa/funcionarios`, { headers: authHeaders });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (Array.isArray(data)) setSystemUsers(data);
      } catch (error) {
        console.error('Error fetching system users:', error);
      }
    })();
    systemUsersRequestRef.current = request;
    void request.finally(() => {
      if (systemUsersRequestRef.current === request) systemUsersRequestRef.current = null;
    });
    return request;
  };

  useEffect(() => {
    if (activeTab !== 'permissoes_cargos') return;
    const refreshTeam = () => void fetchSystemUsers();
    window.addEventListener('koma_team_updated', refreshTeam);
    return () => window.removeEventListener('koma_team_updated', refreshTeam);
  }, [activeTab, apiBaseUrl, authHeaders.Authorization]);

  useEffect(() => {
    if (activeTab === 'permissoes_cargos' && ['pessoas', 'equipe', 'convites', 'entregadores', 'motoboys'].includes(activeSubTab)) {
      void fetchSystemUsers();
      if (['entregadores', 'motoboys'].includes(activeSubTab) && motoboysLoadState === 'idle') {
        void onRefreshMotoboys();
      }
    }
  }, [activeTab, activeSubTab, motoboysLoadState]);

  const hasPendingInvites = systemUsers.some((user) => user.status === 'pendente_ativacao');
  useEffect(() => {
    if (activeTab !== 'permissoes_cargos' || !hasPendingInvites) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) void fetchSystemUsers();
    }, 15000);
    return () => window.clearInterval(timer);
  }, [activeTab, hasPendingInvites, apiBaseUrl, authHeaders.Authorization]);

  const handleAddUser = async (payload: { nome: string; telefone: string; email: string; cargo: string }) => {
    const res = await fetch(`${apiBaseUrl}/caixa/funcionarios`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errorData = await res.json().catch(() => ({}));
      throw new Error(userMessage(errorData.detail, 'Falha ao cadastrar funcionário'));
    }
    await Promise.all([fetchSystemUsers(), onRefreshMotoboys()]);
    window.dispatchEvent(new CustomEvent('koma_team_updated'));
    showToast('Pessoa cadastrada. Convite na fila de envio por e-mail.');
  };

  const handleResendInvite = async (user: SystemUser, email: string) => {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      showToast('Informe um e-mail válido para reenviar o convite.', 'error');
      throw new Error('E-mail inválido.');
    }
    try {
      const res = await fetch(`${apiBaseUrl}/auth/usuarios/${user.id}/reenviar-convite`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      if (res.ok) {
        const data = await res.json();
        await fetchSystemUsers();
        showToast(data.message || `Convite para ${user.nome} na fila de envio por e-mail!`);
      } else {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(userMessage(errorData.detail, 'Não foi possível reenviar o convite no momento.'));
      }
    } catch (err: any) {
      console.error(err);
      showToast(err?.message || 'Erro de conexão.', 'error');
      throw err;
    }
  };

  const handleUpdateAccess = async (
    user: SystemUser,
    payload: { cargo?: string; status?: 'ativo' | 'inativo' },
  ) => {
    try {
      const res = await fetch(`${apiBaseUrl}/auth/usuarios/${user.id}`, {
        method: 'PATCH',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(userMessage(errorData.detail, 'Não foi possível alterar o acesso.'));
      }
      showToast('Acesso atualizado com sucesso!');
      await Promise.all([fetchSystemUsers(), onRefreshMotoboys()]);
      window.dispatchEvent(new CustomEvent('koma_team_updated'));
    } catch (err: any) {
      console.error(err);
      showToast(err?.message || 'Erro ao atualizar o acesso.', 'error');
      throw err;
    }
  };

  const handleReactivateCourier = async (courier: CourierPerson) => {
    try {
      const res = await fetch(`${apiBaseUrl}/comandas/motoboys/cadastro`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nome: courier.nome,
          telefone: courier.telefone,
          ativo: true,
        }),
      });
      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(userMessage(errorData.detail, 'Não foi possível reativar o entregador.'));
      }
      showToast(`Entregador ${courier.nome} reativado com sucesso!`);
      await Promise.all([fetchSystemUsers(), onRefreshMotoboys()]);
      window.dispatchEvent(new CustomEvent('koma_team_updated'));
    } catch (err: any) {
      console.error(err);
      showToast(err?.message || 'Erro ao reativar o entregador.', 'error');
      throw err;
    }
  };

  const handleDeleteUser = async (userId: string, removerCadastro = false) => {
    const message = removerCadastro
      ? 'Remover esta pessoa da equipe? O telefone e o e-mail serão liberados para um novo cadastro. O histórico será preservado e o acesso será encerrado.'
      : 'Desativar este acesso? O histórico será preservado e as sessões atuais serão encerradas.';
    if (!await actionDialog.ask(message)) return;
    try {
      const res = await fetch(`${apiBaseUrl}/auth/usuarios/${userId}${removerCadastro ? "?remover_cadastro=true" : ""}`, {
        method: 'DELETE',
        headers: authHeaders,
      });
      if (res.ok) {
        showToast(removerCadastro ? 'Pessoa removida da equipe. Telefone liberado para novo cadastro!' : 'Acesso desativado e sessões revogadas com sucesso!');
        await Promise.all([fetchSystemUsers(), onRefreshMotoboys()]);
        window.dispatchEvent(new CustomEvent('koma_team_updated'));
      } else {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(userMessage(errorData.detail, 'Erro ao remover a pessoa.'));
      }
    } catch (err: any) {
      console.error(err);
      const message = err?.message || 'Erro ao conectar com o servidor para remover a pessoa.';
      showToast(message, 'error');
      throw err;
    }
  };

  return (
    <>
      {actionDialog.dialog}
      {activeTab === 'permissoes_cargos' && ['pessoas', 'equipe', 'convites'].includes(activeSubTab) && (
        <EquipePessoasTab
          users={systemUsers}
          onCreate={handleAddUser}
          onResendInvite={handleResendInvite}
          onUpdateAccess={handleUpdateAccess}
          onRemove={handleDeleteUser}
        />
      )}
      {activeTab === 'permissoes_cargos' && ['cargos_permissoes', 'cargos', 'permissoes'].includes(activeSubTab) && (
        <EquipeCargosTab apiBaseUrl={apiBaseUrl} authHeaders={authHeaders} />
      )}
      {activeTab === 'permissoes_cargos' && ['entregadores', 'motoboys'].includes(activeSubTab) && (
        <EquipeEntregadoresTab
          motoboys={motoboys}
          motoboysLoadState={motoboysLoadState}
          systemUsers={systemUsers}
          hasCourierApp={hasCourierApp}
          novoMotoboyNome={novoMotoboyNome}
          novoMotoboyTelefone={novoMotoboyTelefone}
          setNewMotoboyNome={setNewMotoboyNome}
          setNewMotoboyTelefone={setNewMotoboyTelefone}
          onAddMotoboy={onAddMotoboy}
          onCreateWithInvite={handleAddUser}
          onGenerateCourierLink={onGenerateCourierLink}
          onRevokeCourierAccess={onRevokeCourierAccess}
          onReactivateCourier={handleReactivateCourier}
          onUpdateAccess={handleUpdateAccess}
          onResendInvite={handleResendInvite}
          onRemoveUser={handleDeleteUser}
          onRetryLoad={() => void onRefreshMotoboys()}
          onOpenDeliveriesOperation={onOpenDeliveriesOperation}
        />
      )}
    </>
  );
}
