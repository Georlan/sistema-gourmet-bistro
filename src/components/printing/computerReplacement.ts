import type { ActionDecision } from '../shared/useActionDialog';
type Agent = {
  agent_id: string;
  is_primary?: boolean;
  online: boolean;
  diagnostics_fresh?: boolean;
  printer_ready?: boolean;
  has_multiple_print_queues?: boolean;
  pending_command?: unknown;
  printer_diagnostics?: { platform?: string; adapter?: string } | null;
};

type Monitor = {
  restaurante_id?: number;
  summary: { primary_agent_id?: string | null; pending: number };
  agents: Agent[];
};

const additional = 'Computador pareado como adicional. O vínculo do principal foi preservado.';
const checkMaintenance = 'Computador pareado. Confira o principal em Configurações → Impressão → Impressoras.';
const uncertain = 'Resposta inconclusiva. Confira o principal e a fila antes de tentar novamente.';

function windowsAgent(agent: Agent) {
  return agent.printer_diagnostics?.platform?.toLowerCase() === 'windows'
    || agent.printer_diagnostics?.adapter?.toLowerCase() === 'windows';
}

export function canReplaceSource(agent: Agent) {
  return windowsAgent(agent) && !agent.online && agent.has_multiple_print_queues === false && !agent.pending_command;
}

export function readyReplacement(agent: Agent) {
  return windowsAgent(agent) && agent.online && agent.diagnostics_fresh && agent.printer_ready && !agent.pending_command;
}

export function confirmComputerReplacement(source: string, target: string, pending: number, ask: ActionDecision) {
  return ask(
    `Substituir ${source} por ${target} como principal?\n\n`
    + 'Confirme que o agente antigo está parado, que a fila do Windows antigo foi conferida '
    + 'e que nenhuma outra rota ou impressora depende dele.\n\n'
    + `Há ${pending} via(s) pendente(s). Confira com a cozinha quais já saíram. `
    + 'Confirmar revoga o vínculo antigo e libera a fila para o novo computador. Cancelar mantém os dois vínculos.',
    'Substituir computador principal?', 'Substituir principal',
  );
}

export function confirmedReplacement(monitor: Monitor, source: string, target: string) {
  const principals = monitor.agents.filter(agent => agent.is_primary);
  return monitor.summary.primary_agent_id === target && principals.length === 1 && principals[0].agent_id === target
    && !monitor.agents.some(agent => agent.agent_id === source);
}

export async function transferComputerPrimary(api: string, headers: Record<string, string>, tenant: number,
  source: string, target: string) {
  const response = await fetch(`${api}/api/print-agents/transfer-primary`, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      previous_agent_id: source, agent_id: target,
      old_agent_stopped_and_queue_checked: true, no_other_print_routes_on_previous_agent: true,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || data?.status !== 'transferred' || data.primary_agent_id !== target || data.restaurante_id !== tenant) {
    throw new Error(!response.ok && response.status < 500 && typeof data?.detail === 'string' ? data.detail : uncertain);
  }
}

// The installed worker starts after the local pairing listener has acknowledged the credential.
// Only this installation's canonical ID can be offered as the replacement.
export async function finishWindowsPairing(api: string, headers: Record<string, string>, tenant: number,
  target: string, currentSession: () => boolean, ask: ActionDecision): Promise<string> {
  const read = async (): Promise<Monitor> => {
    const response = await fetch(`${api}/api/print-agents/monitor?limit=1`, {
      headers, cache: 'no-store', signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) throw new Error(checkMaintenance);
    const data = await response.json();
    if (data.restaurante_id !== tenant || !Array.isArray(data.agents) || !data.summary) throw new Error(checkMaintenance);
    return data;
  };
  let source: string | undefined;
  try {
    for (const delay of [0, 2000, 4000, 8000, 16000, 30000]) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      if (!currentSession()) return '';
      const monitor = await read();
      if (!currentSession()) return '';
      const primary = monitor.agents.find(agent => agent.is_primary);
      if (!primary || primary.agent_id !== monitor.summary.primary_agent_id) return checkMaintenance;
      if (primary.agent_id === target) return 'Este computador já é o principal do restaurante.';
      if (source && primary.agent_id !== source) return checkMaintenance;
      source = primary.agent_id;
      if (!canReplaceSource(primary)) return additional;
      const paired = monitor.agents.find(agent => agent.agent_id === target);
      if (!paired) return checkMaintenance;
      if (paired.printer_diagnostics?.platform && !windowsAgent(paired)) return additional;
      if (!readyReplacement(paired)) continue;
      if (!await confirmComputerReplacement(source, target, monitor.summary.pending, ask)) return additional;
      if (!currentSession()) return '';
      let feedback = uncertain;
      try {
        await transferComputerPrimary(api, headers, tenant, source, target);
        feedback = 'Transferência aceita pelo servidor. Confira o principal e a fila no Caixa.';
      } catch (error) {
        if (error instanceof Error && error.name === 'Error') feedback = error.message;
      }
      if (!currentSession()) return '';
      const updated = await read().catch(() => null);
      if (updated && confirmedReplacement(updated, source, target)) {
        return 'Este Windows é o novo principal. O vínculo anterior foi desativado. Confira a saída no papel.';
      }
      return feedback;
    }
  } catch {
    return checkMaintenance;
  }
  return checkMaintenance;
}
