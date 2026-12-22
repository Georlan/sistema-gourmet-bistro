import { useActionDialog, userMessage } from '../shared/useActionDialog';
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Edit3, Layers, ListChecks, Plus, Search, Trash2, X } from 'lucide-react';
import { AssignGroup, type AssignmentProduct } from './AssignGroup';
import { normalizeChoice, reviewGroups } from '../../domain/complementReview';
import { ReviewGroup } from './ReviewGroup';
import clsx from 'clsx';
import { CardapioDiarioEditor } from './CardapioDiarioEditor';
import { type MeioAMeioPricingRule, meioAMeioPricingRuleLabel, normalizeMeioAMeioPricingRule } from '../../domain/modifierPricing';

export interface OpcaoModificador {
  id?: string;
  grupo_id?: string;
  opcao_origem_id?: string | null;
  nome: string;
  preco_adicional: number;
  ativo: boolean;
}

export interface GrupoModificador {
  id: string;
  nome: string;
  min_selecoes: number;
  max_selecoes: number;
  tipo: 'obrigatorio' | 'opcional' | 'meio_a_meio';
  regra_preco_meio_a_meio?: MeioAMeioPricingRule;
  opcoes: OpcaoModificador[];
  produto_ids: string[];
  produto_ids_herdados?: string[];
  validar_limites_no_pedido?: boolean;
  categoria_ids?: string[];
  incluir_subcategorias?: boolean;
  grupo_origem_id?: string | null;
  preco_novo_adicional?: number | null;
  preco_novo_ovo?: number | null;
}

interface CategoriaHierarquia {
  id: string;
  nome: string;
  destino_impressao?: string;
  parent_id?: string | null;
}

interface ComplementosTabProps {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  produtos: AssignmentProduct[];
  onShowNotification?: (msg: string, type?: 'success' | 'error') => void;
  onGroupsChanged?: () => void;
  marmitariaCadastro?: boolean;
  creationScope?: readonly [number, string];
  menuContext?: {selected?: string; published: string[]};
}

const CREATION_UNAVAILABLE = 'Cadastro ainda indisponível nesta versão. Tente Conferir cadastro mais tarde.';

interface PendingGroupCreation {
  key: string;
  body: string;
  name: string;
}

function getPendingCreation(storageKey: string | null): PendingGroupCreation | null {
  if (!storageKey) return null;
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) || 'null');
    return typeof saved?.key === 'string' && typeof saved.body === 'string'
      && typeof saved.name === 'string' ? saved : null;
  } catch {
    return null;
  }
}

export default function ComplementosTab(props: ComplementosTabProps) {
  const storageKey = props.creationScope
    ? 'koma-group-creation-v1:' + JSON.stringify([props.apiBaseUrl, ...props.creationScope])
    : null;
  const authorization = props.authHeaders.Authorization || props.authHeaders.authorization;
  return <StoreComplements key={JSON.stringify([props.apiBaseUrl, authorization, storageKey])}
    {...props} creationStorageKey={storageKey} />;
}

function StoreComplements({
  apiBaseUrl,
  authHeaders,
  produtos,
  onShowNotification,
  onGroupsChanged,
  marmitariaCadastro = false,
  menuContext,
  creationStorageKey,
}: ComplementosTabProps & { creationStorageKey: string | null }) {
  const actionDialog = useActionDialog(authHeaders.Authorization);
  const [grupos, setGrupos] = useState<GrupoModificador[]>([]);
  const [categorias, setCategorias] = useState<CategoriaHierarquia[]>([]);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [collapsedSearchMatches, setCollapsedSearchMatches] = useState<Set<string>>(() => new Set());
  const optionsPanelPrefix = useId();
  const [loading, setLoading] = useState(true);
  const [matches,setMatches] = useState<ReturnType<typeof reviewGroups>>([]);
  const confirmed = useRef(false);
  const [assigning,setAssigning] = useState<GrupoModificador | null>(null);
  const [groupFilter,setGroupFilter] = useState("all");
  const [productQuery,setProductQuery] = useState("");
  const [search, setSearch] = useState('');
  const groupSearchRef = useRef<HTMLInputElement>(null);
  const [optionSearch, setOptionSearch] = useState('');
  const [newOptionName, setNewOptionName] = useState('');
  const [newOptionPrice, setNewOptionPrice] = useState('0');
  const [newOptionError, setNewOptionError] = useState('');
  const [dailyOpen, setDailyOpen] = useState(false);
  const dailyDialogRef = useRef<HTMLDialogElement>(null);
  const dailyTitleId = useId();
  const [dailyPending, setDailyPending] = useState(false);
  const [showGroupRules, setShowGroupRules] = useState(false);
  const [showAdvancedRules, setShowAdvancedRules] = useState(false);
  const [catalogError, setCatalogError] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const groupNameRef = useRef<HTMLInputElement>(null);
  const editOptionId = useRef<string | undefined>(undefined);
  const editOptionNameRef = useRef<HTMLInputElement>(null);
  const dialogTitleId = useId();
  const groupNameId = useId();
  const [editingGrupo, setEditingGrupo] = useState<GrupoModificador | null>(null);

  const [nome, setNome] = useState('');
  const [tipo, setTipo] = useState<'obrigatorio' | 'opcional' | 'meio_a_meio'>('opcional');
  const [regraMeioAMeio, setRegraMeioAMeio] = useState<MeioAMeioPricingRule>('maior_preco');
  const [minSelecoes, setMinSelecoes] = useState('0');
  const [maxSelecoes, setMaxSelecoes] = useState('1');
  const [opcoes, setOpcoes] = useState<OpcaoModificador[]>([
    { nome: '', preco_adicional: 0, ativo: true },
  ]);
  const [selectedProductIds, setSelectedProductIds] = useState<string[]>([]);
  const [selectedCategoryIds, setSelectedCategoryIds] = useState<string[]>([]);
  const [includeSubcategories, setIncludeSubcategories] = useState(true);
  const [grupoOrigemId, setGrupoOrigemId] = useState('');
  const [precoNovoAdicional, setPrecoNovoAdicional] = useState('5');
  const [precoNovoOvo, setPrecoNovoOvo] = useState('2');
  const [saving, setSaving] = useState(false);
  const saveInFlight = useRef(false);
  const [pendingCreation, setPendingCreation] = useState(() => getPendingCreation(creationStorageKey));
  const reviewCreationRef = useRef<HTMLButtonElement>(null);
  const newGroupButtonRef = useRef<HTMLButtonElement>(null);
  const focusCreationAction = useRef(false);

  useEffect(() => {
    if (isModalOpen || saving || !focusCreationAction.current) return;
    const next = pendingCreation ? reviewCreationRef.current : newGroupButtonRef.current;
    if (next) {
      focusCreationAction.current = false;
      next.focus();
    }
  }, [isModalOpen, pendingCreation, saving, catalogError]);
  const [pendingOptionId, setPendingOptionId] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!isModalOpen || !dialog) return;
    const opener = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    if (!dialog.open) dialog.showModal();
    (editOptionNameRef.current ?? groupNameRef.current)?.focus();
    return () => {
      if (dialog.open) dialog.close();
      document.body.style.overflow = previousOverflow;
      if (opener?.isConnected) opener.focus();
    };
  }, [isModalOpen]);

  useEffect(() => {
    const dialog = dailyDialogRef.current;
    if (!dailyOpen || !dialog) return;
    const opener = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
      document.body.style.overflow = previousOverflow;
      if (opener?.isConnected) opener.focus();
    };
  }, [dailyOpen]);

  const fetchCatalogBindings = async (showLoading = true) => {
    try {
      if (showLoading) setLoading(true);
      setCatalogError(false);
      const [groupsRes, categoriesRes] = await Promise.all([
        fetch(`${apiBaseUrl}/cardapio/modificadores/grupos`, { headers: authHeaders }),
        fetch(`${apiBaseUrl}/cardapio/modificadores/categorias-hierarquia`, { headers: authHeaders }),
      ]);

      if (!groupsRes.ok || !categoriesRes.ok) {
        throw new Error('Não foi possível carregar os grupos de complementos.');
      }
      const groupsData = await groupsRes.json();
      setGrupos(Array.isArray(groupsData) ? groupsData : []);

      if (categoriesRes.ok) {
        const categoriesData = await categoriesRes.json();
        setCategorias(Array.isArray(categoriesData) ? categoriesData : []);
      }
    } catch (err) {
      setCatalogError(true);
      console.error('Erro ao buscar modificadores:', err);
      onShowNotification?.('Não foi possível carregar os complementos.', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchCatalogBindings();
  }, [apiBaseUrl]);

  const orderedCategories = useMemo(() => {
    const byId = new Map(categorias.map((category) => [category.id, category]));
    const depthOf = (category: CategoriaHierarquia) => {
      let depth = 0;
      let parentId = category.parent_id || null;
      const visited = new Set<string>([category.id]);
      while (parentId && byId.has(parentId) && !visited.has(parentId)) {
        visited.add(parentId);
        depth += 1;
        parentId = byId.get(parentId)?.parent_id || null;
      }
      return depth;
    };
    return [...categorias].sort((a, b) => {
      const depthDiff = depthOf(a) - depthOf(b);
      if (a.parent_id === b.parent_id && depthDiff === 0) {
        return a.nome.localeCompare(b.nome, 'pt-BR');
      }
      const aRoot = a.parent_id ? byId.get(a.parent_id)?.nome || a.nome : a.nome;
      const bRoot = b.parent_id ? byId.get(b.parent_id)?.nome || b.nome : b.nome;
      const rootDiff = aRoot.localeCompare(bRoot, 'pt-BR');
      return rootDiff || depthDiff || a.nome.localeCompare(b.nome, 'pt-BR');
    });
  }, [categorias]);

  const categoryDepth = (category: CategoriaHierarquia) => {
    const byId = new Map(categorias.map((item) => [item.id, item]));
    let depth = 0;
    let current = category.parent_id || null;
    const visited = new Set<string>([category.id]);
    while (current && byId.has(current) && !visited.has(current)) {
      visited.add(current);
      depth += 1;
      current = byId.get(current)?.parent_id || null;
    }
    return depth;
  };

  const handleOpenModal = (grupo?: GrupoModificador, optionId?: string) => {
    editOptionId.current = optionId;
    setShowGroupRules(false);
    // Existing complex group policies must remain visible and unchanged until edited.
    setShowAdvancedRules(Boolean(grupo && (
      grupo.tipo === 'meio_a_meio' || grupo.max_selecoes !== 1
      || grupo.min_selecoes > 1
    )));
    setOptionSearch('');
    setProductQuery('');
    setNewOptionName('');
    setNewOptionPrice('0');
    setNewOptionError('');
    if (grupo) {
      setEditingGrupo(grupo);
      setNome(grupo.nome);
      setTipo(grupo.tipo);
      setRegraMeioAMeio(normalizeMeioAMeioPricingRule(grupo.regra_preco_meio_a_meio));
      setMinSelecoes(String(grupo.min_selecoes));
      setMaxSelecoes(String(grupo.max_selecoes));
      setOpcoes(
        grupo.opcoes.length > 0
          ? [...grupo.opcoes].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR', { sensitivity: 'base' })).map((option) => ({ ...option }))
          : marmitariaCadastro ? [] : [{ nome: '', preco_adicional: 0, ativo: true }],
      );
      setSelectedProductIds([...(grupo.produto_ids || [])]);
      setSelectedCategoryIds([...(grupo.categoria_ids || [])]);
      setIncludeSubcategories(grupo.incluir_subcategorias !== false);
    } else {
      setEditingGrupo(null);
      setNome('');
      setTipo('opcional');
      setRegraMeioAMeio('maior_preco');
      setMinSelecoes('0');
      setMaxSelecoes('1');
      setOpcoes(marmitariaCadastro ? [] : [{ nome: '', preco_adicional: 0, ativo: true }]);
      setSelectedProductIds([]);
      setSelectedCategoryIds([]);
      setIncludeSubcategories(true);
    }
    setGrupoOrigemId(grupo?.grupo_origem_id || '');
    setPrecoNovoAdicional(String(grupo?.preco_novo_adicional ?? 5));
    setPrecoNovoOvo(String(grupo?.preco_novo_ovo ?? 2));
    setIsModalOpen(true);
  };

  const prepareNewOption = (): OpcaoModificador | null => {
    const optionName = newOptionName.trim();
    const normalized = normalizeChoice;
    if (!optionName) return null;
    if (opcoes.some(option => normalized(option.nome) === normalized(optionName))) {
      setNewOptionError('Essa opção já está na lista. Use a busca para encontrá-la.');
      return null;
    }
    const price = Number(newOptionPrice);
    if (!Number.isFinite(price) || price < 0) {
      setNewOptionError('Informe um valor igual ou maior que zero.');
      return null;
    }
    return { nome: optionName, preco_adicional: price, ativo: true };
  };

  const handleAddOpcao = () => {
    if (marmitariaCadastro) {
      const option = prepareNewOption();
      if (!option) return;
      setOpcoes(prev => [option, ...prev]);
      setNewOptionName('');
      setNewOptionPrice('0');
      setNewOptionError('');
    } else {
      setOpcoes(prev => [...prev, { nome: '', preco_adicional: 0, ativo: true }]);
    }
    setOptionSearch('');
  };

  const handleRemoveOpcao = async (idx: number) => {
    const selected = opcoes[idx];
    if (selected.id && !await actionDialog.ask(`Remover ${selected.nome} do cadastro? Os adicionais vinculados também serão removidos. O histórico dos pedidos será preservado.`)) return;
    setOpcoes((prev) => prev.filter((option, index) => selected.id ? option.id !== selected.id : index !== idx));
  };

  const handleOpcaoChange = (idx: number, field: keyof OpcaoModificador, value: unknown) => {
    setOpcoes((prev) => prev.map((option, index) => (
      index === idx ? { ...option, [field]: value } : option
    )));
  };

  const toggleProductSelection = (productId: string) => {
    setSelectedProductIds((prev) => (
      prev.includes(productId)
        ? prev.filter((id) => id !== productId)
        : [...prev, productId]
    ));
  };

  const toggleCategorySelection = (categoryId: string) => {
    setSelectedCategoryIds((prev) => (
      prev.includes(categoryId)
        ? prev.filter((id) => id !== categoryId)
        : [...prev, categoryId]
    ));
  };

  const visibleProducts = produtos.filter(p => normalizeChoice(p.nome).includes(normalizeChoice(productQuery)));
  const allVisibleProductsSelected = visibleProducts.length > 0 && visibleProducts.every(p => selectedProductIds.includes(p.id));
  const handleSelectAllProducts = () => {
    const visibleIds = new Set(visibleProducts.map(p => p.id));
    setSelectedProductIds(prev => allVisibleProductsSelected
      ? prev.filter(id => !visibleIds.has(id))
      : [...new Set([...prev, ...visibleIds])]);
  };

  const min = Math.max(0, parseInt(minSelecoes, 10) || 0);
  const max = Math.max(1, parseInt(maxSelecoes, 10) || 1);
  const supportsOrderLimits = tipo !== 'meio_a_meio' && !grupoOrigemId;
  // Ative somente quando o operador reconfigura limites de um grupo genérico.
  // Editar cadastro/vínculos não deve mudar a regra de venda de grupos antigos.
  const revisingLegacyLimits = !!editingGrupo
    && !editingGrupo.validar_limites_no_pedido
    && !marmitariaCadastro && supportsOrderLimits
    && editingGrupo.tipo !== 'meio_a_meio' && !editingGrupo.grupo_origem_id
    && (min !== editingGrupo.min_selecoes || max !== editingGrupo.max_selecoes);

  const rememberCreation = (intent: PendingGroupCreation | null) => {
    setPendingCreation(intent);
    if (!creationStorageKey) return;
    try {
      if (intent) sessionStorage.setItem(creationStorageKey, JSON.stringify(intent));
      else sessionStorage.removeItem(creationStorageKey);
    } catch {
      // In-memory recovery still works when browser storage is unavailable.
    }
  };

  const sendGroupCreation = async (intent: PendingGroupCreation, retrying = false) => {
    const response = await fetch(`${apiBaseUrl}/cardapio/modificadores/grupos/criacao-confirmada`, {
      method: 'POST',
      signal: AbortSignal.timeout(15_000),
      headers: { ...authHeaders, 'Content-Type': 'application/json', 'X-Idempotency-Key': intent.key },
      body: intent.body,
    });
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      if (response.status === 422 || response.status === 409) {
        // A definitive rejection from the create route: allow correction.
        rememberCreation(null);
        onShowNotification?.(userMessage(errorData.detail, 'Não foi possível criar o grupo.'), 'error');
        return;
      }
      if (response.status === 404 || response.status === 405) {
        throw new Error(CREATION_UNAVAILABLE);
      }
      throw new Error('Não foi possível confirmar o cadastro.');
    }
    const receipt = await response.json();
    if (response.status !== 201 || !receipt?.id) throw new Error('Não foi possível confirmar o cadastro.');
    rememberCreation(null);
    onShowNotification?.(retrying ? 'Envio conferido. Veja o estado atual na lista.' : 'Grupo criado com sucesso!', 'success');
    setIsModalOpen(false);
    onGroupsChanged?.();
    await fetchCatalogBindings();
  };

  const retryGroupCreation = async () => {
    if (!pendingCreation || saveInFlight.current) return;
    saveInFlight.current = true;
    focusCreationAction.current = true;
    setSaving(true);
    try {
      await sendGroupCreation(pendingCreation, true);
    } catch (err) {
      onShowNotification?.(err instanceof Error && err.message === CREATION_UNAVAILABLE
        ? err.message : 'Cadastro ainda sem confirmação. Confira novamente quando a conexão voltar.', 'error');
    } finally {
      saveInFlight.current = false;
      setSaving(false);
    }
  };

  const handleSaveGrupo = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saveInFlight.current || (!editingGrupo && pendingCreation)) return;
    const reviewed = confirmed.current;
    confirmed.current = false;
    if (!nome.trim()) {
      onShowNotification?.('Informe o nome do grupo de complementos.', 'error');
      return;
    }

    const pendingOption = marmitariaCadastro && newOptionName.trim() ? prepareNewOption() : null;
    if (marmitariaCadastro && newOptionName.trim() && !pendingOption) return;
    const validOptions = [...(pendingOption ? [pendingOption] : []), ...opcoes].filter((option) => option.nome.trim().length > 0);
    if (validOptions.length === 0 && !editingGrupo) {
      onShowNotification?.('Adicione ao menos 1 opção de complemento.', 'error');
      return;
    }

    if (min > max) {
      onShowNotification?.('O mínimo de opções não pode ser maior que o máximo.', 'error');
      return;
    }

    if (!reviewed) {
      const similar = reviewGroups(grupos, {
        id: editingGrupo?.id || '', nome, tipo, min_selecoes:min, max_selecoes:max,
        opcoes:validOptions, produto_ids:selectedProductIds, regra_preco_meio_a_meio:regraMeioAMeio,
        validar_limites_no_pedido: editingGrupo ? (editingGrupo.validar_limites_no_pedido || revisingLegacyLimits) : supportsOrderLimits,
        grupo_origem_id:grupoOrigemId || null, preco_novo_adicional:grupoOrigemId?Number(precoNovoAdicional):null,
        preco_novo_ovo:grupoOrigemId?Number(precoNovoOvo):null,
      });
      if(similar.length) {setMatches(similar); return;}
    }
    // The disabled button only takes effect after React renders again.
    saveInFlight.current = true;
    setSaving(true);
    try {
      const payload = {
        grupo_origem_id: grupoOrigemId || null,
        preco_novo_adicional: grupoOrigemId ? Number(precoNovoAdicional) : null,
        preco_novo_ovo: grupoOrigemId ? Number(precoNovoOvo) : null,
        nome: nome.trim(),
        tipo,
        regra_preco_meio_a_meio: tipo === 'meio_a_meio' ? regraMeioAMeio : 'maior_preco',
        min_selecoes: min,
        max_selecoes: max,
        opcoes: validOptions.map((option) => ({
          ...option,
          nome: option.nome.trim(),
          preco_adicional: parseFloat(String(option.preco_adicional)) || 0,
        })),
        produto_ids: selectedProductIds,
        ...(editingGrupo ? { produto_ids_anteriores: editingGrupo.produto_ids } : {}),
        ...(!editingGrupo || revisingLegacyLimits ? { validar_limites_no_pedido: supportsOrderLimits } : {}),
        categoria_ids: selectedCategoryIds,
        incluir_subcategorias: includeSubcategories,
        // A complete snapshot prevents a stale cadastro from changing statuses,
        // overwriting prices/names, or removing an option added in another session.
        ...(editingGrupo ? { configuracao_original: {
          nome: editingGrupo.nome,
          tipo: editingGrupo.tipo,
          min_selecoes: editingGrupo.min_selecoes,
          max_selecoes: editingGrupo.max_selecoes,
          validar_limites_no_pedido: Boolean(editingGrupo.validar_limites_no_pedido),
          regra_preco_meio_a_meio: editingGrupo.regra_preco_meio_a_meio || 'maior_preco',
          categoria_ids: editingGrupo.categoria_ids || [],
          incluir_subcategorias: editingGrupo.incluir_subcategorias !== false,
          grupo_origem_id: editingGrupo.grupo_origem_id || null,
          preco_novo_adicional: editingGrupo.preco_novo_adicional ?? null,
          preco_novo_ovo: editingGrupo.preco_novo_ovo ?? null,
        }, opcoes_originais: editingGrupo.opcoes.map((option) => ({
          id: option.id!,
          nome: option.nome,
          preco_adicional: Number(option.preco_adicional),
          ativo: option.ativo !== false,
        })) } : {}),
      };

      if (!editingGrupo) {
        const intent = { key: crypto.randomUUID(), body: JSON.stringify(payload), name: payload.nome };
        rememberCreation(intent);
        try {
          await sendGroupCreation(intent);
        } catch (err) {
          focusCreationAction.current = true;
          setIsModalOpen(false);
          onShowNotification?.(err instanceof Error && err.message === CREATION_UNAVAILABLE
            ? err.message : 'Cadastro sem confirmação. Use Conferir cadastro para retomar o mesmo envio.', 'error');
        }
        return;
      }

      const response = await fetch(`${apiBaseUrl}/cardapio/modificadores/grupos/${editingGrupo.id}`, {
        method: 'PUT',
        headers: {
          ...authHeaders,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(userMessage(errorData.detail, 'Erro ao salvar grupo de complementos'));
      }

      onShowNotification?.('Grupo atualizado com sucesso!', 'success');
      setIsModalOpen(false);
      onGroupsChanged?.();
      await fetchCatalogBindings();
    } catch (err) {
      onShowNotification?.(
        err instanceof Error ? err.message : 'Falha ao salvar grupo',
        'error',
      );
    } finally {
      saveInFlight.current = false;
      setSaving(false);
    }
  };

  const handleDeleteGrupo = async (id: string) => {
    if (!await actionDialog.ask('Deseja realmente excluir este grupo de complementos?')) return;
    try {
      const response = await fetch(`${apiBaseUrl}/cardapio/modificadores/grupos/${id}`, {
        method: 'DELETE',
        headers: authHeaders,
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(typeof body?.detail === 'string' ? body.detail : 'Erro ao excluir grupo.');
      }
      onShowNotification?.('Grupo excluído com sucesso.', 'success');
      setGrupos((prev) => prev.filter((group) => group.id !== id));
      onGroupsChanged?.();
    } catch (err) {
      onShowNotification?.(
        err instanceof Error ? err.message : 'Erro ao excluir grupo.',
        'error',
      );
    }
  };

  const toggleOptionAvailability = async (option: OpcaoModificador) => {
    if (!option.id || pendingOptionId) return;
    setPendingOptionId(option.id);
    try {
      const response = await fetch(`${apiBaseUrl}/cardapio/modificadores/opcoes/${encodeURIComponent(option.id)}/disponibilidade`, {
        method: 'PATCH',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ativo: option.ativo === false, ativo_anterior: option.ativo !== false }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || typeof data?.ativo !== 'boolean') {
        if (response.status === 409) await fetchCatalogBindings(false);
        throw new Error(userMessage(data?.detail, 'Não foi possível atualizar a disponibilidade.'));
      }
      await fetchCatalogBindings(false);
      onShowNotification?.(data.ativo ? 'Complemento disponível.' : 'Complemento pausado e oculto do cardápio online.', 'success');
    } catch (err) {
      onShowNotification?.(err instanceof Error ? err.message : 'Falha ao atualizar complemento.', 'error');
    } finally { setPendingOptionId(null); }
  };

  const validOptionsForReview = opcoes.map(o=>normalizeChoice(o.nome)).filter(Boolean);
  const groupQuery = normalizeChoice(search);
  const optionQuery = normalizeChoice(optionSearch);
  const savedOptionNames = useMemo(() => new Map(
    editingGrupo?.opcoes.map(option => [option.id, normalizeChoice(option.nome)]),
  ), [editingGrupo]);
  const visibleEditorOptions = opcoes.map((option, index) => ({ option, index })).filter(({ option }) => (
    !optionQuery || !option.nome || normalizeChoice(option.nome).includes(optionQuery)
    // A opção encontrada pelo nome salvo não desaparece enquanto o operador digita o novo nome.
    || Boolean(option.id && savedOptionNames.get(option.id)?.includes(optionQuery))
  ));
  const changeSearch = (value: string) => {
    setSearch(value);
    setCollapsedSearchMatches(new Set());
  };
  const filteredGrupos = useMemo(() => {
    const query = normalizeChoice(search);
    return [...grupos].filter(group => groupFilter==='all' ||
      (groupFilter==='included' && group.opcoes.some(o=>Number(o.preco_adicional)===0)) ||
      (groupFilter==='paid' && group.opcoes.some(o=>Number(o.preco_adicional)>0)) ||
      (groupFilter==='unlinked' && !group.produto_ids.length && !group.produto_ids_herdados?.length && !group.categoria_ids?.length))
      .filter((group) => normalizeChoice(group.nome).includes(query) || group.opcoes.some(option => normalizeChoice(option.nome).includes(query))).sort((a, b) => Number(Boolean(a.grupo_origem_id)) - Number(Boolean(b.grupo_origem_id)) || a.nome.localeCompare(b.nome, 'pt-BR'));
  }, [grupos, search, groupFilter]);

  // Reverse-usage lineage computed purely from already-loaded produtos, categorias, and grupos.
  const groupUsageMap = useMemo(() => {
    const productsById = new Map(produtos.map(p => [p.id,p]));
    const usage = new Map<string, { count: number; names: string[] }>();
    for (const group of grupos) {
      const matchedIds = new Set([...(group.produto_ids || []), ...(group.produto_ids_herdados || [])]);
      const names = Array.from(matchedIds)
        .map((id) => productsById.get(id)?.nome)
        .filter((name): name is string => Boolean(name))
        .sort((a, b) => a.localeCompare(b, 'pt-BR'));
      usage.set(group.id, { count: matchedIds.size, names });
    }

    return usage;
  }, [grupos, produtos]);

  return (
    <div className="space-y-2 min-w-0">
      {actionDialog.dialog}
      {matches.length>0 && <ReviewGroup matches={matches} editing={!!editingGrupo} close={()=>setMatches([])}
        reuse={group=>{setMatches([]);setAssigning(group);}}
        proceed={()=>{
          setMatches([]);
          confirmed.current=true;
          dialogRef.current?.querySelector('form')?.requestSubmit();
          confirmed.current=false;
        }} />}
      {assigning && <AssignGroup group={assigning} products={produtos} categories={categorias} close={()=>setAssigning(null)} save={async ids=>{
        const response = await fetch(`${apiBaseUrl}/cardapio/modificadores/grupos/${encodeURIComponent(assigning.id)}/produtos`,{
          method:'PATCH', headers:{...authHeaders,'Content-Type':'application/json'},
          body:JSON.stringify({produto_ids:ids,produto_ids_anteriores:assigning.produto_ids}),
        });
        if(!response.ok) throw new Error(userMessage((await response.json().catch(()=>({}))).detail,'Não foi possível atribuir. Tente novamente.'));
        setGrupos(prev=>prev.map(g=>g.id===assigning.id?{...g,produto_ids:ids}:g));
        onGroupsChanged?.();
        onShowNotification?.('Vínculos atualizados.', 'success');
      }} />}
      {catalogError && (
        <div
          role="alert"
          className="rounded-2xl border p-5 text-sm text-koma-foreground"
          style={{
            background: 'var(--koma-danger-bg)',
            borderColor: 'var(--koma-danger-border)',
            color: 'var(--koma-danger-text)',
          }}
        >
          Não foi possível conferir o cadastro atual.{' '}
          <button onClick={() => void fetchCatalogBindings()} className="font-bold underline">Tentar novamente</button>
        </div>
      )}
      {dailyOpen && <dialog ref={dailyDialogRef} aria-labelledby={dailyTitleId}
        onCancel={event => { event.preventDefault(); if (!dailyPending) setDailyOpen(false); }}
        className="fixed inset-0 m-auto w-[calc(100%_-_1rem)] max-w-[70rem] max-h-[calc(100dvh_-_1rem)] overflow-hidden rounded-2xl border border-koma-border bg-koma-panel p-0 text-koma-foreground shadow-xl backdrop:bg-black/60">
        <div className="flex max-h-[calc(100dvh_-_1rem)] min-w-0 flex-col">
          <div className="flex min-w-0 items-center justify-between gap-2 border-b border-koma-border px-3 py-2 sm:px-4">
            <div className="min-w-0">
              <h3 id={dailyTitleId} className="text-base font-bold" style={{fontFamily:'var(--koma-font-display)'}}>Disponibilidade em lote</h3>
              <p className="text-xs text-koma-secondary">Para fechar depois de alterar, salve ou desfaça a seleção.</p>
            </div>
            <button type="button" disabled={dailyPending} onClick={() => setDailyOpen(false)}
              className="koma-btn-secondary min-h-11 shrink-0 rounded-xl px-3 text-xs font-bold disabled:opacity-40">Fechar</button>
          </div>
          <div className="min-h-0 min-w-0 overflow-auto p-3 sm:p-4">
            {catalogError
              ? <p role="alert">Não foi possível atualizar os complementos. Feche e tente novamente.</p>
              : loading ? <p role="status">Carregando complementos…</p>
                : <CardapioDiarioEditor menuContext={menuContext} grupos={grupos} apiBaseUrl={apiBaseUrl} authHeaders={authHeaders}
                    onDirtyChange={setDailyPending} onReload={async () => { setDailyPending(false); await fetchCatalogBindings(); }}
                    onSaved={async () => { onShowNotification?.('Cardápio do dia salvo.', 'success'); await fetchCatalogBindings(false); }} />}
          </div>
        </div>
      </dialog>}
      {!catalogError && <section aria-label="Grupos de complementos" className="min-w-0 space-y-3">
      <div className="rounded-xl border border-koma-border bg-koma-panel px-3 py-2.5">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-2.5">
          <div className="min-w-0">
            <h3 className="text-lg font-bold leading-tight" style={{ fontFamily: 'var(--koma-font-display)' }}>Complementos</h3>
            <p className="hidden text-xs text-koma-secondary sm:block">Opções, preços e produtos vinculados</p>
          </div>
          <button ref={newGroupButtonRef} type="button" disabled={loading || Boolean(pendingCreation)} onClick={() => handleOpenModal()}
            className="koma-btn-primary inline-flex min-h-11 shrink-0 items-center justify-center justify-self-end gap-1 rounded-xl px-2.5 text-xs font-bold disabled:opacity-40">
            <Plus size={16} aria-hidden="true" /> Novo Grupo
          </button>
          <div className="relative min-w-0">
            <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-koma-muted" aria-hidden="true" />
            <input ref={groupSearchRef} type="search" aria-label="Buscar grupo ou opção"
              placeholder="Grupo / opção" value={search}
              onChange={event => changeSearch(event.target.value)}
              className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input py-2 pl-9 pr-2 text-sm text-koma-foreground placeholder:text-xs placeholder:text-koma-muted focus:outline-none focus:border-koma-border-strong" />
          </div>
          <div className="min-w-0">
            <label className="sr-only" htmlFor="complement-group-filter">Filtrar grupos</label>
            <select id="complement-group-filter" value={groupFilter} onChange={event => setGroupFilter(event.target.value)}
              className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 text-sm text-koma-foreground">
              <option value="all">Todos os grupos</option>
              <option value="included">Incluídos</option>
              <option value="paid">Com acréscimo</option>
              <option value="unlinked">Sem vínculo</option>
            </select>
          </div>
          {pendingCreation && (
            <div className="col-span-2 min-w-0 border-t border-koma-border pt-2">
              <p className="break-words text-xs text-koma-secondary" role="status">
                Cadastro sem confirmação: <strong>{pendingCreation.name}</strong>
              </p>
              <button ref={reviewCreationRef} type="button" disabled={saving || loading}
                onClick={() => void retryGroupCreation()}
                className="koma-btn-primary min-h-11 rounded-xl px-2.5 text-xs font-bold disabled:opacity-40">
                {saving ? 'Conferindo…' : 'Conferir cadastro'}
              </button>
            </div>
          )}
          {marmitariaCadastro && (
            <div className="col-span-2">
              <button type="button" disabled={loading} onClick={() => setDailyOpen(true)}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-xs font-semibold text-koma-secondary hover:bg-koma-raised hover:text-koma-foreground disabled:opacity-40">
                <ListChecks size={16} aria-hidden="true" /> Disponibilidade em lote
              </button>
            </div>
          )}
        </div>
      </div>

      {loading ? (
        <div role="status" className="divide-y divide-koma-border rounded-xl border border-koma-border bg-koma-panel">
          <span className="sr-only">Carregando complementos...</span>
          {[0, 1, 2].map(row => <div key={row} aria-hidden="true" className="flex min-h-20 items-center justify-between gap-4 px-3 py-4">
            <div className="space-y-2"><div className="h-4 w-28 rounded bg-koma-raised" /><div className="h-3 w-20 rounded bg-koma-raised" /></div>
            <div className="h-9 w-20 rounded-lg bg-koma-raised" />
          </div>)}
        </div>
      ) : filteredGrupos.length === 0 ? (
        <div className="rounded-2xl border border-koma-border bg-koma-card px-4 py-8 text-center">
          <Layers aria-hidden="true" className="mx-auto mb-3 h-8 w-8 text-koma-muted" />
          <h3 role="status" className="text-sm font-bold text-koma-foreground" style={{ fontFamily: 'var(--koma-font-display)' }}>
            {grupos.length > 0 ? 'Nenhum resultado' : 'Nenhum grupo cadastrado'}
          </h3>
          {grupos.length > 0 && (
            <button
              type="button"
              onClick={() => {
                changeSearch('');
                setGroupFilter('all');
                groupSearchRef.current?.focus();
              }}
              className="mt-2 inline-flex min-h-11 items-center rounded-xl border border-koma-border bg-koma-panel px-4 text-sm font-semibold text-koma-foreground transition hover:bg-koma-raised"
            >
              Limpar busca
            </button>
          )}
        </div>
      ) : (
        <ul className="min-w-0 overflow-hidden rounded-xl border border-koma-border bg-koma-panel">
          {filteredGrupos.map((group) => {
            const usage = groupUsageMap.get(group.id) ?? { count: 0, names: [] };
            const previewNames = usage.names.slice(0, 2);
            const extraCount = Math.max(0, usage.count - previewNames.length);
            const hasPaid = group.opcoes.some(option => Number(option.preco_adicional) > 0);
            const allPaid = hasPaid && group.opcoes.every(option => Number(option.preco_adicional) > 0);
            const typeLabel = group.tipo === 'meio_a_meio'
              ? `Meio a meio · ${meioAMeioPricingRuleLabel(group.regra_preco_meio_a_meio)}`
              : hasPaid ? allPaid ? 'Adicionais pagos' : 'Escolhas gratuitas e pagas' : 'Escolhas incluídas no preço';
            const rule = marmitariaCadastro && !group.validar_limites_no_pedido
              ? 'Limites por produto quando configurados'
              : group.min_selecoes === 0 ? `Até ${group.max_selecoes} ${group.max_selecoes === 1 ? 'opção' : 'opções'}`
                : group.min_selecoes === group.max_selecoes ? `Escolha ${group.min_selecoes} ${group.min_selecoes === 1 ? 'opção' : 'opções'}`
                  : `Escolha de ${group.min_selecoes} a ${group.max_selecoes} opções`;
            const sourceName = group.grupo_origem_id && grupos.find(item => item.id === group.grupo_origem_id)?.nome;
            const available = group.opcoes.filter(option => option.ativo !== false).length;
            const categoryCount = group.categoria_ids?.length ?? 0;
            const matchesOption = (option: OpcaoModificador) =>
              Boolean(groupQuery && normalizeChoice(option.nome).includes(groupQuery));
            const matchedOptionSearch = Boolean(groupQuery && !normalizeChoice(group.nome).includes(groupQuery) && group.opcoes.some(matchesOption));
            const optionsOpen = matchedOptionSearch ? !collapsedSearchMatches.has(group.id) : expanded.has(group.id);
            const visibleOptions = optionsOpen ? [...group.opcoes].sort((a, b) => (
              Number(matchesOption(b)) - Number(matchesOption(a)) || a.nome.localeCompare(b.nome, 'pt-BR', { sensitivity: 'base' })
            )) : [];
            const optionsPanelId = `${optionsPanelPrefix}-${group.id}`;
            return (
              <li key={group.id} className="min-w-0 border-b border-koma-border px-3 py-2 last:border-b-0">
                <div className="grid min-w-0 gap-x-4 gap-y-1.5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] lg:items-center">
                  <div className="min-w-0">
                    <h4 className="break-words text-base font-bold leading-snug text-koma-foreground" style={{ fontFamily: 'var(--koma-font-display)' }}>{group.nome}</h4>
                    <p className="break-words text-xs font-semibold leading-snug" style={{ color: hasPaid ? 'var(--koma-warning-text)' : 'var(--koma-info-text)' }}>
                      {`${typeLabel} · ${group.min_selecoes > 0 ? 'Seleção obrigatória' : 'Seleção opcional'}`}
                    </p>
                  </div>
                  <div className="min-w-0 break-words text-xs leading-snug text-koma-secondary">
                    <p><strong className="font-semibold tabular-nums text-koma-foreground">{usage.count ? `${usage.count} ${usage.count === 1 ? 'produto' : 'produtos'}` : categoryCount ? `${categoryCount} ${categoryCount === 1 ? 'categoria vinculada' : 'categorias vinculadas'}` : 'Sem vínculo'}</strong>
                      {previewNames.length > 0 && ` · ${previewNames.join(', ')}${extraCount ? ` +${extraCount}` : ''}`}
                      {usage.count > 0 && categoryCount > 0 && ` · ${categoryCount} ${categoryCount === 1 ? 'categoria' : 'categorias'}`}
                    </p>
                    <p>{rule} · {available}/{group.opcoes.length} disponíveis</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 lg:justify-end">
                    <button type="button" aria-expanded={optionsOpen} aria-controls={optionsPanelId}
                      onClick={() => (matchedOptionSearch ? setCollapsedSearchMatches : setExpanded)(current => {
                        const next = new Set(current);
                        if (next.has(group.id)) next.delete(group.id); else next.add(group.id);
                        return next;
                      })}
                      className="inline-flex min-h-11 items-center gap-1 rounded-lg px-1 text-xs font-bold text-koma-foreground hover:underline focus-visible:outline-2">
                      Opções ({group.opcoes.length}) <ChevronDown size={14} aria-hidden="true" className={optionsOpen ? 'rotate-180' : undefined} />
                    </button>
                    <button type="button" aria-label="Vincular produtos" onClick={e => { e.currentTarget.focus(); setAssigning(group); }}
                      className="koma-btn-secondary min-h-11 rounded-xl px-2.5 text-xs font-bold focus-visible:outline-2">
                      Vincular
                    </button>
                    <button type="button" title="Editar" onClick={() => handleOpenModal(group)}
                      className="koma-btn-secondary inline-flex min-h-11 items-center gap-1 rounded-xl px-2.5 text-xs font-bold focus-visible:outline-2">
                      <Edit3 size={14} aria-hidden="true" /> Editar
                    </button>
                  </div>
                </div>
                <div id={optionsPanelId} hidden={!optionsOpen} className="min-w-0 border-t border-koma-border pt-2">
                  {optionsOpen && <>
                  {sourceName && <p className="mb-2 text-xs text-koma-secondary">A disponibilidade dos adicionais automáticos acompanha {sourceName}.</p>}
                  <div className="grid min-w-0 gap-1 sm:grid-cols-2">
                    {visibleOptions.map(option => (
                      <div key={option.id || option.nome} className="flex min-w-0 items-center gap-2 rounded-lg border border-koma-border bg-koma-card px-2 py-1 text-xs">
                        <div className="min-w-0 flex-1 break-words">
                          {option.id && !option.opcao_origem_id ? (
                            <button type="button" aria-label={`Editar opção ${option.nome}`}
                              onClick={event => { event.currentTarget.focus(); handleOpenModal(group, option.id); }}
                              className="inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-md text-left text-xs font-semibold text-koma-foreground hover:underline focus-visible:outline-2">
                              <span className="min-w-0 [overflow-wrap:anywhere]">{option.nome}</span>
                              <Edit3 size={13} className="shrink-0 text-koma-secondary" aria-hidden="true" />
                            </button>
                          ) : <p className="font-semibold text-koma-foreground">{option.nome}</p>}
                          <p className={clsx('text-koma-secondary', option.id && !option.opcao_origem_id && '-mt-1 pb-1')}>{option.ativo === false ? 'Pausado' : 'Disponível'}{option.opcao_origem_id ? ' · Automático' : ''}</p>
                        </div>
                        <span className="shrink-0 font-semibold tabular-nums text-koma-secondary">
                          {option.preco_adicional > 0 ? `+ R$ ${Number(option.preco_adicional).toFixed(2).replace('.', ',')}` : 'Incluído'}
                        </span>
                        {option.id && !option.opcao_origem_id && (
                          <button type="button" disabled={pendingOptionId !== null} onClick={() => void toggleOptionAvailability(option)}
                            aria-label={`${option.ativo === false ? 'Reativar' : 'Pausar'} ${option.nome}`}
                            className="koma-btn-secondary min-h-11 shrink-0 rounded-lg px-2 text-xs font-bold disabled:opacity-50">
                            {pendingOptionId === option.id ? 'Salvando…' : option.ativo === false ? 'Reativar' : 'Pausar'}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                  <button type="button" onClick={() => handleDeleteGrupo(group.id)} className="min-h-11 px-2 text-xs font-bold" style={{color:'var(--koma-danger-text)'}}>Excluir grupo</button>
                  </>}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      </section>}
      {isModalOpen && (
        <dialog ref={dialogRef} aria-modal="true" aria-labelledby={dialogTitleId}
          onCancel={event => { event.preventDefault(); if (!saveInFlight.current) setIsModalOpen(false); }}
          onClose={() => { if (!dialogRef.current?.open && !saveInFlight.current) setIsModalOpen(false); }}
          onKeyDown={event => {
            if (event.key !== 'Tab') return;
            const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button, input, select, textarea, summary, a[href], [tabindex="0"]'))
              .filter(control => !control.matches(':disabled') && control.getClientRects().length > 0);
            const first = controls[0];
            const last = controls.at(-1);
            if (!first) { event.preventDefault(); return; }
            if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
          }}
          className="fixed inset-0 m-auto w-[calc(100%_-_2rem)] max-w-3xl max-h-[calc(100dvh_-_2rem)] overflow-hidden rounded-2xl border border-koma-border bg-koma-panel p-0 text-koma-foreground shadow-2xl backdrop:bg-black/60">
          <div className="p-3 sm:p-4 space-y-3 max-h-[calc(100dvh_-_2rem)] flex flex-col">
            <div className="flex items-center justify-between border-b border-koma-border pb-3 shrink-0">
              <h3 id={dialogTitleId} className="flex items-center gap-2 text-base font-bold text-koma-foreground" style={{ fontFamily: 'var(--koma-font-display)' }}>
                <Layers className="w-4 h-4" style={{ color: 'var(--koma-success-text)' }} />
                {editingGrupo ? 'Editar Grupo de Complementos' : 'Novo Grupo de Complementos'}
              </h3>
              <button
                type="button"
                aria-label="Fechar cadastro de complementos"
                disabled={saving}
                onClick={() => setIsModalOpen(false)}
                className="grid min-h-11 min-w-11 shrink-0 place-items-center rounded-xl text-koma-muted hover:bg-koma-raised hover:text-koma-foreground disabled:opacity-50"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            {editingGrupo && (groupUsageMap.get(editingGrupo.id)?.count || 0)>1 && <p role="status" className="p-2 text-sm font-bold">Alterações neste grupo afetam {groupUsageMap.get(editingGrupo.id)?.count} produtos.</p>}
            <form id="complement-group-form" onSubmit={handleSaveGrupo} className="min-h-0 min-w-0 overflow-y-auto flex-1 pr-1">
              <fieldset disabled={saving} className="min-w-0 space-y-4">
              <div>
                <label htmlFor={groupNameId} className="block text-xs font-bold text-koma-muted mb-1">Nome do Grupo</label>
                <input
                  id={groupNameId}
                  ref={groupNameRef}
                  type="text"
                  placeholder="Ex: Queijos e Cremosos, Molhos, Ponto da Carne"
                  value={nome}
                  onChange={(event) => setNome(event.target.value)}
                  className="min-h-11 w-full px-3 py-2 bg-koma-input border border-koma-border rounded-xl text-sm text-koma-foreground focus:outline-none focus:border-koma-border-strong"
                  required
                />
              </div>

              {marmitariaCadastro && <div
                className="space-y-2 rounded-xl border border-koma-border p-2"
                style={{
                  background: 'var(--koma-success-bg)',
                  borderColor: 'var(--koma-success-border)',
                }}
              >
                <div className="grid grid-cols-[minmax(0,1fr)_5rem_auto] items-end gap-2 sm:grid-cols-[minmax(0,1fr)_6rem_auto]">
                <label className="block min-w-0 text-xs text-koma-muted">Nome da nova opção
                  <input aria-label="Nome da nova opção" placeholder="Ex.: Costela cozida" value={newOptionName} disabled={saving} onChange={event => { setNewOptionName(event.target.value); setNewOptionError(''); }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); handleAddOpcao(); } }} className="mt-1 min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-sm text-koma-foreground" />
                </label>
                  <label className="min-w-0 text-xs text-koma-muted">Preço (R$)
                    <input aria-label="Valor da nova opção" type="number" min="0" step="0.01" value={newOptionPrice} disabled={saving} onChange={event => { setNewOptionPrice(event.target.value); setNewOptionError(''); }} className="mt-1 min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-sm text-koma-foreground tabular-nums" />
                  </label>
                  <button
                    type="button"
                    onClick={handleAddOpcao}
                    disabled={saving || !newOptionName.trim()}
                    className="min-h-11 shrink-0 rounded-xl px-2.5 py-2 text-xs font-bold disabled:opacity-50"
                    style={{
                      background: 'var(--koma-action-bg)',
                      color: 'var(--koma-action-text)',
                    }}
                  >
                    <Plus size={18}/><span className="sr-only">Adicionar à lista</span>
                  </button>
                </div>
                <p className="text-xs text-koma-muted">R$ 0 = incluído.</p>
                {editingGrupo && grupos.some(group => group.grupo_origem_id === editingGrupo.id) && <p className="text-xs text-koma-muted">O adicional pago será criado automaticamente com o preço configurado no grupo de adicionais.</p>}
                {newOptionError && <p role="alert" className="text-xs font-semibold" style={{ color: 'var(--koma-danger-text)' }}>{newOptionError}</p>}
              </div>}
              <div className="space-y-2 pt-2 border-t border-koma-border">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-bold text-koma-foreground">Opções e preços</h4>
                  {!marmitariaCadastro && <button
                    type="button"
                    onClick={handleAddOpcao}
                    className="inline-flex min-h-11 items-center gap-1 px-1.5 text-xs font-bold"
                    style={{ color: 'var(--koma-success-text)' }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Adicionar Opção</span>
                  </button>}
                </div>
                {editingGrupo && <label className="block text-xs text-koma-muted">Buscar opção neste grupo<input type="search" aria-label="Buscar opção neste grupo" value={optionSearch} onChange={event => setOptionSearch(event.target.value)} placeholder="Ex.: costela" className="mt-1 min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-sm text-koma-foreground" /></label>}

                <div className="space-y-2">
                  {optionQuery && !visibleEditorOptions.length && (
                    <p role="status" className="text-xs text-koma-secondary">Nenhuma opção encontrada.</p>
                  )}
                  {visibleEditorOptions.map(({ option, index }) => (
                    <div key={`${option.id || 'new'}-${index}`} className="flex items-center gap-2 bg-koma-card p-2 rounded-xl border border-koma-border">
                      <input
                        type="text"
                        ref={option.id && option.id === editOptionId.current ? editOptionNameRef : undefined}
                        autoFocus={!option.id && !option.nome}
                        disabled={Boolean(grupoOrigemId && option.opcao_origem_id)}
                        aria-label={`Nome da opção ${index + 1}`}
                        placeholder="Nome da opção (ex: Bacon Crocante)"
                        value={option.nome}
                        onChange={(event) => handleOpcaoChange(index, 'nome', event.target.value)}
                        className="min-h-10 min-w-0 flex-1 px-2.5 py-1.5 bg-koma-input border border-koma-border rounded-lg text-xs text-koma-foreground focus:outline-none focus:border-koma-border-strong"
                        required
                      />
                      <div className="relative w-[4.75rem] shrink-0 sm:w-24">
                        <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-koma-muted">R$</span>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          aria-label={`Preço da opção ${index + 1} em reais`}
                          value={option.preco_adicional}
                          onChange={(event) => handleOpcaoChange(index, 'preco_adicional', event.target.value)}
                          className="min-h-10 w-full pl-8 pr-2 py-1.5 bg-koma-input border border-koma-border rounded-lg text-xs text-koma-foreground tabular-nums focus:outline-none focus:border-koma-border-strong"
                        />
                      </div>
                      {!option.opcao_origem_id && (
                        <button
                          type="button"
                          onClick={() => handleRemoveOpcao(index)}
                          className="grid min-h-10 min-w-10 place-items-center rounded-lg hover:bg-koma-raised"
                          style={{ color: 'var(--koma-danger-text)', minWidth: 44, minHeight: 44 }}
                          aria-label="Remover opção"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <details className="space-y-2 rounded-xl border border-koma-border px-3">
                <summary className="min-h-11 py-3 cursor-pointer text-sm font-bold">Vincular produtos ({selectedProductIds.length})</summary>
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <label className="text-sm font-bold text-koma-foreground">Produtos ({selectedProductIds.length} selecionados)</label>
                  </div>
                  <button
                    type="button"
                    onClick={handleSelectAllProducts}
                    disabled={!visibleProducts.length}
                    className="text-xs font-bold text-koma-muted hover:text-koma-foreground shrink-0"
                  >
                    {allVisibleProductsSelected ? 'Desmarcar visíveis' : 'Selecionar visíveis'}
                  </button>
                </div>

                <input type="search" aria-label="Buscar produto para vincular" placeholder="Buscar produto" value={productQuery} onChange={e=>setProductQuery(e.target.value)} className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 text-sm"/>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 max-h-44 overflow-y-auto p-1 bg-koma-card border border-koma-border rounded-xl">
                  {visibleProducts.map((product) => {
                    const selected = selectedProductIds.includes(product.id);
                    return (
                      <button
                        key={product.id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => toggleProductSelection(product.id)}
                        className={clsx(
                          'flex min-h-10 items-center gap-2 p-2 rounded-lg text-left text-xs transition border',
                          selected
                            ? 'font-bold'
                            : 'bg-koma-raised border-transparent text-koma-muted hover:text-koma-foreground',
                        )}
                        style={
                          selected
                            ? {
                                background: 'var(--koma-success-bg)',
                                borderColor: 'var(--koma-success-border)',
                                color: 'var(--koma-success-text)',
                              }
                            : undefined
                        }
                      >
                        <span
                          className="w-4 h-4 rounded flex items-center justify-center border shrink-0"
                          style={
                            selected
                              ? {
                                  background: 'var(--koma-action-bg)',
                                  borderColor: 'var(--koma-action-bg)',
                                  color: 'var(--koma-action-text)',
                                }
                              : { borderColor: 'var(--koma-border-strong)' }
                          }
                        >
                          {selected && <Check className="w-3 h-3 stroke-[3]" />}
                        </span>
                        <span className="truncate">{product.nome}</span>
                      </button>
                    );
                  })}
                </div>
              </details>

              {marmitariaCadastro && (
                <button
                  type="button"
                  aria-expanded={showGroupRules}
                  onClick={() => setShowGroupRules(value => !value)}
                  className="min-h-11 rounded-xl border border-koma-border px-3 text-xs font-bold"
                  style={{ color: 'var(--koma-success-text)' }}
                >
                  Limites de seleção
                </button>
              )}
              {marmitariaCadastro && showGroupRules && <p className="text-xs text-koma-muted">Quentinhas usam os limites de Produtos. Para outros itens, escolha os limites abaixo.</p>}
              {!marmitariaCadastro && (
                <div className="rounded-xl border border-koma-border bg-koma-card p-3 space-y-3">
                  <div>
                    <p className="text-xs font-bold text-koma-foreground">Como o cliente escolhe?</p>
                    <p className="mt-1 text-xs text-koma-muted">R$ 0 = incluído. Outros valores = adicional pago.</p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <button
                      type="button"
                      aria-pressed={tipo === 'opcional' && minSelecoes === '0' && maxSelecoes === '1'}
                      onClick={() => { setTipo('opcional'); setMinSelecoes('0'); setMaxSelecoes('1'); setShowAdvancedRules(false); }}
                      className={clsx('min-h-11 rounded-xl border px-3 py-2 text-left text-xs font-bold transition-colors', tipo === 'opcional' && minSelecoes === '0' && maxSelecoes === '1' ? 'border-transparent' : 'border-koma-border bg-koma-panel text-koma-muted hover:text-koma-foreground')}
                      style={tipo === 'opcional' && minSelecoes === '0' && maxSelecoes === '1' ? { background: 'var(--kc-chrome-selected, var(--koma-action-bg))', color: 'var(--kc-chrome-on-selected, var(--koma-action-text))' } : undefined}
                    >
                      Opcional · até uma escolha
                    </button>
                    <button
                      type="button"
                      aria-pressed={tipo === 'obrigatorio' && minSelecoes === '1' && maxSelecoes === '1'}
                      onClick={() => { setTipo('obrigatorio'); setMinSelecoes('1'); setMaxSelecoes('1'); setShowAdvancedRules(false); }}
                      className={clsx('min-h-11 rounded-xl border px-3 py-2 text-left text-xs font-bold transition-colors', tipo === 'obrigatorio' && minSelecoes === '1' && maxSelecoes === '1' ? 'border-transparent' : 'border-koma-border bg-koma-panel text-koma-muted hover:text-koma-foreground')}
                      style={tipo === 'obrigatorio' && minSelecoes === '1' && maxSelecoes === '1' ? { background: 'var(--kc-chrome-selected, var(--koma-action-bg))', color: 'var(--kc-chrome-on-selected, var(--koma-action-text))' } : undefined}
                    >
                      Obrigatória · escolha uma
                    </button>
                  </div>
                  {revisingLegacyLimits && <p role="status" className="text-xs font-semibold text-koma-secondary">
                    O pedido vai validar os novos limites deste grupo. Conte opções distintas, sem repetir a mesma opção.
                  </p>}
                  <button type="button" className="text-xs font-semibold text-koma-secondary underline" aria-expanded={showAdvancedRules} onClick={() => setShowAdvancedRules(value => !value)}>
                    {showAdvancedRules ? 'Ocultar regras avançadas' : 'Permitir múltiplas escolhas (avançado)'}
                  </button>
                </div>
              )}
              {((!marmitariaCadastro && showAdvancedRules) || (marmitariaCadastro && showGroupRules)) && (
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-bold text-koma-muted mb-1">Regra de seleção</label>
                  <select
                    aria-label="Tipo de seleção do grupo"
                    value={tipo}
                    onChange={(event) => setTipo(event.target.value as typeof tipo)}
                    className="min-h-11 w-full px-3 py-2 bg-koma-input border border-koma-border rounded-xl text-xs text-koma-foreground focus:outline-none focus:border-koma-border-strong"
                  >
                    <option value="opcional">Opcional</option>
                    <option value="obrigatorio">Obrigatório</option>
                    <option value="meio_a_meio">Meio a Meio</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold text-koma-muted mb-1">Mínimo</label>
                  <input
                    aria-label="Mínimo de seleções do grupo"
                    type="number"
                    min="0"
                    value={minSelecoes}
                    onChange={(event) => setMinSelecoes(event.target.value)}
                    className="min-h-11 w-full px-3 py-2 bg-koma-input border border-koma-border rounded-xl text-xs text-koma-foreground tabular-nums focus:outline-none focus:border-koma-border-strong"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-koma-muted mb-1">Máximo</label>
                  <input
                    aria-label="Máximo de seleções do grupo"
                    type="number"
                    min="1"
                    value={maxSelecoes}
                    onChange={(event) => setMaxSelecoes(event.target.value)}
                    className="min-h-11 w-full px-3 py-2 bg-koma-input border border-koma-border rounded-xl text-xs text-koma-foreground tabular-nums focus:outline-none focus:border-koma-border-strong"
                    required
                  />
                </div>
              </div>
              )}
              {tipo === 'meio_a_meio' && (
                <div className="rounded-xl border border-koma-border bg-koma-card p-3">
                  <label className="block text-xs font-bold text-koma-muted mb-1">Regra de preço (Meio a Meio)</label>
                  <select
                    aria-label="Regra de preço para sabores meio a meio"
                    value={regraMeioAMeio}
                    onChange={(event) => setRegraMeioAMeio(normalizeMeioAMeioPricingRule(event.target.value))}
                    className="min-h-11 w-full px-3 py-2 bg-koma-input border border-koma-border rounded-xl text-xs text-koma-foreground focus:outline-none focus:border-koma-border-strong"
                  >
                    <option value="maior_preco">Maior valor entre os sabores (padrão)</option>
                    <option value="media">Média proporcional dos sabores</option>
                    <option value="soma">Soma dos sabores</option>
                  </select>
                </div>
              )}

              {marmitariaCadastro && !showGroupRules && (
                <div
                  className="text-xs text-koma-secondary"
                  style={{
                    background: 'var(--koma-success-bg)',
                    borderColor: 'var(--koma-success-border)',
                    color: 'var(--koma-text-secondary)',
                  }}
                >
                  Para quentinhas, configure o mínimo e o máximo em cada tamanho na aba Produtos.
                </div>
              )}
              {marmitariaCadastro && (
                <details className="space-y-2 rounded-xl border border-koma-border p-3">
                  <summary className="cursor-pointer text-xs font-bold text-koma-foreground">Configuração dos adicionais pagos</summary>
                  <p className="text-xs text-koma-muted">Use esta configuração no grupo de adicionais para acompanhar outro grupo. Para cadastrar uma proteína, basta adicionar seu nome acima.</p>
                  <label className="block text-xs font-bold text-koma-muted" htmlFor="complement-source">Sincronizar adicionais com</label>
                  <select id="complement-source" value={grupoOrigemId} onChange={event => setGrupoOrigemId(event.target.value)} className="min-h-11 w-full rounded-xl bg-koma-input border border-koma-border p-2 text-sm text-koma-foreground">
                    <option value="">Cadastro independente</option>
                    {grupos.filter(group => group.id !== editingGrupo?.id && !group.grupo_origem_id).map(group => <option key={group.id} value={group.id}>{group.nome}</option>)}
                  </select>
                  {grupoOrigemId && <>
                    <p className="text-xs text-koma-muted">Nome e disponibilidade acompanham o grupo escolhido. Os preços existentes são mantidos.</p>
                    <div className="grid grid-cols-2 gap-3">
                      <label className="text-xs">Novos adicionais (R$)<input aria-label="Preço de novos adicionais" type="number" min="0.01" step="0.01" required value={precoNovoAdicional} onChange={event => setPrecoNovoAdicional(event.target.value)} className="mt-1 min-h-11 w-full rounded-xl bg-koma-input border border-koma-border p-2 tabular-nums" /></label>
                      <label className="text-xs">Novos ovos (R$)<input aria-label="Preço de novos ovos" type="number" min="0.01" step="0.01" required value={precoNovoOvo} onChange={event => setPrecoNovoOvo(event.target.value)} className="mt-1 min-h-11 w-full rounded-xl bg-koma-input border border-koma-border p-2 tabular-nums" /></label>
                    </div>
                  </>}
                </details>
              )}

              <details className={marmitariaCadastro && !showGroupRules ? 'hidden' : 'space-y-2 pt-2 border-t border-koma-border'}>
                <summary className="min-h-11 py-3 cursor-pointer font-bold text-sm">Categorias ({selectedCategoryIds.length})</summary>
                <div>
                  <p className="text-xs text-koma-subtle mt-0.5">
                    Inclui todos os produtos da categoria.
                  </p>
                </div>

                {orderedCategories.length === 0 ? (
                  <div className="text-xs text-koma-muted bg-koma-card border border-koma-border rounded-xl p-3">
                    Nenhuma categoria disponível.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-44 overflow-y-auto p-1 bg-koma-card border border-koma-border rounded-xl">
                    {orderedCategories.map((category) => {
                      const selected = selectedCategoryIds.includes(category.id);
                      const depth = categoryDepth(category);
                      return (
                        <button
                          key={category.id}
                          type="button"
                          onClick={() => toggleCategorySelection(category.id)}
                          className={clsx(
                            'flex min-h-10 items-center gap-2 p-2 rounded-lg text-left text-xs transition border',
                            selected
                              ? 'font-bold'
                              : 'bg-koma-raised border-transparent text-koma-muted hover:text-koma-foreground',
                          )}
                          style={{
                            paddingLeft: `${8 + depth * 16}px`,
                            ...(selected
                              ? {
                                  background: 'var(--koma-success-bg)',
                                  borderColor: 'var(--koma-success-border)',
                                  color: 'var(--koma-success-text)',
                                }
                              : {}),
                          }}
                        >
                          <span
                            className="w-4 h-4 rounded flex items-center justify-center border shrink-0"
                            style={
                              selected
                                ? {
                                    background: 'var(--koma-action-bg)',
                                    borderColor: 'var(--koma-action-bg)',
                                    color: 'var(--koma-action-text)',
                                  }
                                : { borderColor: 'var(--koma-border-strong)' }
                            }
                          >
                            {selected && <Check className="w-3 h-3 stroke-[3]" />}
                          </span>
                          <span className="truncate">{depth > 0 ? '↳ ' : ''}{category.nome}</span>
                        </button>
                      );
                    })}
                  </div>
                )}

                <label className="flex items-center gap-2 text-xs text-koma-muted cursor-pointer bg-koma-raised border border-koma-border rounded-xl px-3 py-2">
                  <input
                    type="checkbox"
                    checked={includeSubcategories}
                    onChange={(event) => setIncludeSubcategories(event.target.checked)}
                    disabled={selectedCategoryIds.length === 0}
                    className="rounded border-koma-border"
                  />
                  <span>Incluir automaticamente todas as subcategorias atuais e futuras</span>
                </label>
              </details>



              {new Set(validOptionsForReview).size < validOptionsForReview.length && <p role="status">Há opções com o mesmo nome neste grupo. Confira os preços antes de salvar.</p>}
              </fieldset>
            </form>
              <div className="flex items-center justify-end gap-2 pt-2 border-t border-koma-border shrink-0">

                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setIsModalOpen(false)}
                  className="koma-btn-secondary min-h-11 px-4 py-2 text-xs font-bold rounded-xl disabled:opacity-50"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  form="complement-group-form"
                  disabled={saving}
                  className="koma-btn-primary min-h-11 px-5 py-2 text-xs font-bold rounded-xl disabled:opacity-50"
                >
                  {saving ? 'Salvando...' : editingGrupo ? 'Atualizar Grupo' : 'Criar Grupo'}
                </button>
              </div>
          </div>
        </dialog>
      )}
    </div>
  );
}
