from decimal import Decimal
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from typing import Any, List, Literal, Optional, Union
from datetime import datetime
import uuid
from .application.orders.checkout_review import CheckoutReview
from .services.operational_modes import normalize_active_order_types

# ----------------- AUTHENTICATION -----------------
class LoginRequest(BaseModel):
    username: str
    password: str
    restaurante_id: Optional[int] = Field(default=None, gt=0)

class UsuarioResponse(BaseModel):
    id: str
    nome: str
    telefone: Optional[str] = None
    email: Optional[str] = None
    cargo: Optional[str] = "garcom"
    restaurante_id: Optional[int] = None
    status: Optional[str] = "pendente_ativacao"
    created_at: Optional[datetime] = None
    convite_email_status: Optional[str] = None
    usuario: Optional[str] = None
    role: Optional[str] = None

    model_config = ConfigDict(from_attributes=True)


class UsuarioInviteResponse(UsuarioResponse):
    """Confirma o agendamento sem expor o token secreto ao navegador."""

    convite_agendado: bool = False

class UsuarioCreate(BaseModel):
    nome: str = Field(min_length=1, max_length=100)
    telefone: str = Field(min_length=10, max_length=20)
    email: Optional[str] = Field(default=None, max_length=100)
    cargo: Literal["gerente", "caixa", "garcom", "atendente", "cozinha", "motoboy"] = "garcom"

    @field_validator("nome")
    @classmethod
    def validate_nome(cls, value: str) -> str:
        nome = value.strip()
        if not nome:
            raise ValueError("Nome é obrigatório.")
        return nome

    @field_validator("email")
    @classmethod
    def validate_email(cls, value):
        if value is None:
            return None
        value = value.strip().lower()
        import re
        if not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", value):
            raise ValueError("Informe um e-mail válido.")
        return value

    model_config = ConfigDict(extra="forbid")


class TeamInviteResend(BaseModel):
    email: Optional[str] = Field(default=None, max_length=100)

    @field_validator("email")
    @classmethod
    def validate_email(cls, value):
        return UsuarioCreate.validate_email(value)


class UsuarioAccessUpdate(BaseModel):
    cargo: Optional[Literal["gerente", "caixa", "garcom", "atendente", "cozinha", "motoboy"]] = None
    status: Optional[Literal["ativo", "inativo"]] = None

    @model_validator(mode="after")
    def validate_mutation(self):
        if self.cargo is None and self.status is None:
            raise ValueError("Informe ao menos uma alteração de cargo ou status.")
        return self

    model_config = ConfigDict(extra="forbid")


class LoginResponse(BaseModel):
    access_token: str
    token_type: str
    garcom: UsuarioResponse
    usuario: UsuarioResponse

class AtivarContaRequest(BaseModel):
    token_convite: str = Field(min_length=1, max_length=128)
    email: str = Field(min_length=3, max_length=100)
    senha: str = Field(min_length=8, max_length=72)

    @field_validator("senha")
    @classmethod
    def validate_bcrypt_password_size(cls, value: str) -> str:
        if len(value.encode("utf-8")) > 72:
            raise ValueError("A senha deve possuir no máximo 72 bytes.")
        return value


# ----------------- CATEGORY & OBSERVATION -----------------
class CategoriaResponse(BaseModel):
    marmitaria_tamanho: bool = False
    id: str
    nome: str
    destino_impressao: str
    ordem_exibicao: Optional[int] = None

    model_config = ConfigDict(from_attributes=True)

class ObservacaoPredefinidaResponse(BaseModel):
    id: int
    categoria_id: str
    texto: str

    model_config = ConfigDict(from_attributes=True)


# ----------------- CARDAPIOS (MULTI-MENU) -----------------
class CardapioResponse(BaseModel):
    id: str
    nome: str
    identificador: str
    descricao: Optional[str] = ""
    ordem_exibicao: int = 0
    criado_em: Optional[datetime] = None
    atualizado_em: Optional[datetime] = None

    model_config = ConfigDict(from_attributes=True)


class CardapioCreate(BaseModel):
    nome: str = Field(min_length=1, max_length=64)
    identificador: str = Field(min_length=1, max_length=32)
    descricao: Optional[str] = Field(default="", max_length=255)
    ordem_exibicao: int = 0


class CardapioUpdate(BaseModel):
    nome: Optional[str] = Field(default=None, min_length=1, max_length=64)
    descricao: Optional[str] = Field(default=None, max_length=255)
    ordem_exibicao: Optional[int] = None


class CardapiosListResponse(BaseModel):
    cardapios_ativos_ids: List[str] = Field(default_factory=list)
    cardapio_ativo_id: Optional[str] = None
    cardapio_ativo_nome: Optional[str] = None
    multi_cardapio_enabled: bool = False
    cardapios: List[CardapioResponse]


# ----------------- PRODUCT -----------------
ALLOWED_PRODUCT_SELO_VALUES = frozenset({
    "novidade",
    "mais_vendido",
    "recomendado",
    "edicao_limitada",
})


def _normalize_and_validate_selo(value):
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError("Selo inválido.")
    cleaned = value.strip()
    if not cleaned:
        return None
    if cleaned not in ALLOWED_PRODUCT_SELO_VALUES:
        raise ValueError(
            "Selo inválido. Use um dos valores permitidos: "
            "novidade, mais_vendido, recomendado ou edicao_limitada."
        )
    return cleaned


def _validate_non_negative_promo_price(value):
    if value is None or value == "":
        return None
    import math
    try:
        numeric = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError("Preço promocional inválido.") from exc
    if not math.isfinite(numeric) or numeric < 0:
        raise ValueError("Preço promocional deve ser maior ou igual a zero.")
    return numeric


class ProdutoBase(BaseModel):
    id: str
    nome: str
    categoria_id: str
    cardapio_id: Optional[str] = None
    preco: float
    descricao: Optional[str] = ""
    imagem: Optional[str] = ""
    imagens_galeria: Optional[List[str]] = Field(default_factory=list)
    ativo: bool = True
    somente_promocao: bool = False
    destaque: bool = False
    selo: Optional[str] = None
    preco_promocional: Optional[float] = None
    ordem_exibicao: Optional[int] = None

    @field_validator("descricao", "imagem", mode="before")
    @classmethod
    def null_to_empty_str(cls, v):
        if v is None:
            return ""
        return v

    @field_validator("imagens_galeria", mode="before")
    @classmethod
    def null_to_empty_list(cls, v):
        if v is None:
            return []
        return v

    @field_validator("destaque", mode="before")
    @classmethod
    def null_to_false(cls, v):
        if v is None:
            return False
        return v


class ProdutoCreate(ProdutoBase):
    cardapios_extras_ids: List[str] = Field(default_factory=list, max_length=50)

    @field_validator("selo", mode="before")
    @classmethod
    def validate_selo(cls, v):
        return _normalize_and_validate_selo(v)

    @field_validator("preco_promocional", mode="before")
    @classmethod
    def validate_preco_promocional(cls, v):
        return _validate_non_negative_promo_price(v)

    @model_validator(mode="after")
    def validate_promo_less_than_price(self):
        if self.preco_promocional is not None:
            if Decimal(str(self.preco_promocional)) >= Decimal(str(self.preco)):
                raise ValueError("Preço promocional deve ser menor que o preço normal do produto.")
        return self


class ProdutoUpdate(BaseModel):
    cardapios_extras_ids: List[str] = Field(default_factory=list, max_length=50)
    nome: Optional[str] = None
    categoria_id: Optional[str] = None
    cardapio_id: Optional[str] = None
    preco: Optional[float] = None
    descricao: Optional[str] = None
    imagem: Optional[str] = None
    imagens_galeria: Optional[List[str]] = None
    ativo: Optional[bool] = None
    somente_promocao: Optional[bool] = None
    destaque: Optional[bool] = None
    selo: Optional[str] = None
    preco_promocional: Optional[float] = None
    ordem_exibicao: Optional[int] = None

    @field_validator("selo", mode="before")
    @classmethod
    def validate_selo(cls, v):
        return _normalize_and_validate_selo(v)

    @field_validator("preco_promocional", mode="before")
    @classmethod
    def validate_preco_promocional(cls, v):
        return _validate_non_negative_promo_price(v)

    @model_validator(mode="after")
    def validate_promo_less_than_price(self):
        if self.preco_promocional is not None and self.preco is not None:
            if Decimal(str(self.preco_promocional)) >= Decimal(str(self.preco)):
                raise ValueError("Preço promocional deve ser menor que o preço normal do produto.")
        return self

class ProdutoResponse(ProdutoBase):
    cardapios_extras_ids: List[str] = Field(default_factory=list)
    familia_id: Optional[str] = None
    variacao_rotulo: Optional[str] = None
    marmitaria_tamanho: Optional[str] = None
    categoria: Optional[CategoriaResponse] = None
    model_config = ConfigDict(from_attributes=True)

# Lightweight nested schemas (used inside Item/Comanda to avoid circular imports)
class ProdutoSimples(BaseModel):
    id: str
    nome: str
    preco: float
    ativo: bool = True
    model_config = ConfigDict(from_attributes=True)

class UsuarioSimples(BaseModel):
    id: str
    nome: str
    role: str
    model_config = ConfigDict(from_attributes=True)


# ----------------- MESA (TABLE) -----------------
class MesaBase(BaseModel):
    id: int = Field(ge=1)
    capacidade: int = Field(ge=1)
    nome: Optional[str] = None

class MesaCreate(BaseModel):
    id: int = Field(ge=1)
    capacidade: int = Field(ge=1)
    nome: Optional[str] = None

class MesaUpdate(BaseModel):
    nome: Optional[str] = None
    capacidade: Optional[int] = Field(default=None, ge=1)

class CancelarConsumoMesaRequest(BaseModel):
    motivo: str = Field(min_length=3, max_length=300)


class CancelarItensMesaRequest(CancelarConsumoMesaRequest):
    item_ids: List[str] = Field(min_length=1, max_length=200)

class MesaResponse(MesaBase):
    model_config = ConfigDict(from_attributes=True)


# ----------------- ITEM -----------------
class ItemUpdate(BaseModel):
    observacao: Optional[str] = None
    cliente_nome: Optional[str] = None
    quantidade_adicional: Optional[int] = None


class ItemModifierResponse(BaseModel):
    id: str
    nome: str
    preco: float
    grupo_id: Optional[str] = None
    grupo_nome: Optional[str] = None


class ItemResponse(BaseModel):
    id: str
    comanda_id: str
    lancamento_id: str
    # Identity of the original order, including after an item transfer.
    lancamento_display_number: Optional[str] = None
    lancamento_timestamp: Optional[datetime] = None
    lancamento_origem: Optional[str] = None
    lancamento_responsavel_nome: Optional[str] = None
    produto_id: str
    preco_unit: float
    observacao: str
    cliente_nome: str
    status: str
    cancelado_por: Optional[str] = None
    impresso_em: Optional[datetime] = None
    pago: bool
    modificadores: List[ItemModifierResponse] = Field(default_factory=list)
    composicao_agrupada: bool = False
    # Nested: produto name for display (populated via SQLAlchemy relationship)
    produto: Optional[ProdutoSimples] = None

    model_config = ConfigDict(from_attributes=True)


# ----------------- COMANDA -----------------
class EstoqueAlertaResponse(BaseModel):
    insumo_id: str
    nome: str
    saldo_atual: float
    unidade_medida: str


class ComandaResponse(BaseModel):
    id: str
    cliente_id: Optional[str] = None
    mesa_id: Optional[int] = None
    mesa_origem_id: Optional[int] = None
    mesa_transferida_de: Optional[int] = None
    garcom_id: str
    tipo: str
    identificador: Optional[str] = None
    numero_pedido: int
    fechada: bool
    criado_em: datetime
    fechado_em: Optional[datetime] = None
    valor_pago: float
    valor_desconto_cupom: float = 0.0
    valor_desconto_cashback: float = 0.0
    
    # Delivery attributes
    delivery_status: Optional[str] = None
    delivery_telefone: Optional[str] = None
    delivery_endereco: Optional[str] = None
    delivery_taxa: float = 0.0
    delivery_forma_pagamento: Optional[str] = None
    delivery_troco_para: Optional[float] = None
    motoboy_id: Optional[int] = None

    # Cashier flow
    status_comanda: Optional[str] = None  # null | aguardando_pagamento

    # Informational only: zero/negative stock never blocks the order.
    estoque_alertas: List[EstoqueAlertaResponse] = Field(default_factory=list)

    model_config = ConfigDict(from_attributes=True)


class DeliveryAddressSnapshotSchema(BaseModel):
    """Contrato compartilhado de endereço para Cardápio Online e Caixa/PDV."""

    logradouro: str = Field(min_length=1, max_length=180)
    numero: str = Field(min_length=1, max_length=32)
    complemento: Optional[str] = Field(default=None, max_length=120)
    area_id: Optional[str] = Field(default=None, pattern=r"^[a-f0-9]{32}$")
    bairro: str = Field(default="", max_length=100)
    cidade: str = Field(default="", max_length=100)
    uf: str = Field(default="", max_length=2)
    cep: str = Field(default="", max_length=10)
    referencia: Optional[str] = Field(default=None, max_length=180)
    latitude: Optional[float] = Field(default=None, ge=-90, le=90)
    longitude: Optional[float] = Field(default=None, ge=-180, le=180)

    @field_validator(
        "logradouro",
        "numero",
        "complemento",
        "bairro",
        "cidade",
        "referencia",
        mode="before",
    )
    @classmethod
    def normalize_text(cls, value):
        if value is None:
            return None
        return " ".join(str(value).strip().split())

    @field_validator("uf")
    @classmethod
    def normalize_state(cls, value: str) -> str:
        state = value.strip().upper()
        if state and (len(state) != 2 or not state.isalpha()):
            raise ValueError("UF deve conter 2 letras.")
        return state

    @field_validator("cep")
    @classmethod
    def normalize_postal_code(cls, value: str) -> str:
        postal_code = "".join(character for character in str(value or "") if character.isdigit())
        if postal_code and len(postal_code) != 8:
            raise ValueError("CEP deve conter 8 dígitos quando informado.")
        return postal_code

    @model_validator(mode="after")
    def validate_coordinate_pair(self):
        if (self.latitude is None) != (self.longitude is None):
            raise ValueError("Latitude e longitude devem ser informadas juntas.")
        if self.latitude == 0 and self.longitude == 0:
            raise ValueError("As coordenadas não podem ser 0,0.")
        return self

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


# ----------------- ACTIONS & CREATIONS -----------------
class ComandaCreate(BaseModel):
    idempotency_key: Optional[str] = Field(default=None, min_length=8, max_length=96, pattern=r"^[A-Za-z0-9_-]+$")
    mesa_id: Optional[int] = None
    garcom_id: str
    tipo: str = "Consumo no Local"
    identificador: Optional[str] = None
    delivery_status: Optional[str] = None
    delivery_telefone: Optional[str] = None
    delivery_endereco: Optional[str] = None
    delivery_taxa: float = 0.0
    motoboy_id: Optional[int] = None

class ItemCreate(BaseModel):
    produto_id: str
    observacao: str = ""
    cliente_nome: str = "Consumo Geral"

class VendaDiretaItemSchema(BaseModel):
    produto_id: str
    observacao: Optional[str] = None
    cliente_nome: Optional[str] = None

class VendaDiretaCreate(BaseModel):
    cliente_id: Optional[str] = None
    mesa_id: Optional[int] = None
    garcom_id: Optional[str] = None
    tipo: str = "Retirada"
    identificador: Optional[str] = None
    delivery_status: Optional[str] = None
    delivery_telefone: Optional[str] = None
    delivery_endereco: Optional[str] = None
    address_snapshot: Optional[DeliveryAddressSnapshotSchema] = None
    delivery_taxa: float = 0.0
    delivery_forma_pagamento: Optional[
        Literal["pix", "dinheiro", "cartao_credito", "cartao_debito"]
    ] = None
    delivery_troco_para: Optional[float] = Field(default=None, ge=0)
    origem: Optional[Literal["smartpos"]] = None
    idempotency_key: Optional[str] = Field(default=None, min_length=8, max_length=128)
    onboarding_test: bool = False
    promocao_id: Optional[str] = Field(default=None, min_length=1, max_length=64)
    promocao_item_indices: Optional[List[int]] = Field(default=None, min_length=1, max_length=25)
    promocao_preco_esperado: Optional[Decimal] = Field(default=None, ge=0, le=100000, max_digits=8, decimal_places=2)
    itens: List[VendaDiretaItemSchema] = Field(min_length=1)

class LancamentoCreate(BaseModel):
    garcom_id: str
    # Proveniencia operacional para UX. Não concede permissão nem altera RBAC.
    origem: Optional[Literal["smartpos"]] = None
    # Mantém o mesmo lote quando a resposta HTTP se perde e o operador tenta
    # novamente. Sem isso, uma oscilação de rede pode duplicar itens/cozinha.
    idempotency_key: Optional[str] = Field(default=None, min_length=8, max_length=128)
    itens: List[ItemCreate]

class LancamentoResponse(BaseModel):
    id: str
    display_number: Optional[str] = None
    comanda_id: str
    garcom_id: str
    origem: str = "desconhecida"
    timestamp: datetime
    itens: List[ItemResponse] = []
    dispensado_impressao: Optional[bool] = False

    model_config = ConfigDict(from_attributes=True)

class ExternalOrderSource(BaseModel):
    channel: str


class ComandaDetail(ComandaResponse):
    # Bairro persistido, para a leitura operacional resumida do Kanban.
    delivery_bairro: Optional[str] = None
    impressao_primeira_via_falhou: bool = False
    online_payment_status: Optional[str] = None
    confirmed_payment_method: Optional[str] = None
    scheduled_for: Optional[datetime] = None
    scheduled_window_ends_at: Optional[datetime] = None
    ifood_preparation_starts_at: Optional[datetime] = None
    source: ExternalOrderSource | None = None
    delivered_by: Optional[str] = None
    pending_external_confirm: bool = False
    has_sync_divergence: bool = False
    outbound_status: Optional[str] = None
    prepaid_platform_fee: float | None = None
    payment_needs_review: bool = False
    payment_review_reason: Optional[str] = None
    itens: List[ItemResponse] = []
    lancamentos: List[LancamentoResponse] = []
    # Nested: garcom name (populated via SQLAlchemy relationship)
    criada_por: Optional[UsuarioSimples] = None


# ----------------- CAIXA (CASHIER SHIFT & PAYMENTS) -----------------
class CaixaTurnoCreate(BaseModel):
    saldo_inicial: float

class CaixaTurnoFechar(BaseModel):
    declarado_dinheiro: float
    declarado_pix: float
    declarado_cartao: float

class CaixaTurnoResponse(BaseModel):
    id: int
    aberto_por_id: str
    aberto_em: datetime
    fechado_em: Optional[datetime] = None
    fechado_por_id: Optional[str] = None
    saldo_inicial: float
    declarado_dinheiro: Optional[float] = None
    declarado_pix: Optional[float] = None
    declarado_cartao: Optional[float] = None
    status: str

    model_config = ConfigDict(from_attributes=True)

class CaixaMovimentacaoCreate(BaseModel):
    tipo: str  # "suprimento" | "sangria"
    valor: float
    descricao: str = ""
    motivo: Optional[str] = None
    observacao: Optional[str] = None

class SangriaCreate(BaseModel):
    valor: float
    motivo: Optional[str] = None
    observacao: Optional[str] = None

class SuprimentoCreate(BaseModel):
    valor: float
    motivo: Optional[str] = None
    observacao: Optional[str] = None

class CaixaMovimentacaoResponse(BaseModel):
    id: int
    turno_id: int
    usuario_id: Optional[str] = None
    usuario_nome: Optional[str] = None
    tipo: str
    valor: float
    saldo_anterior: float = 0.0
    saldo_posterior: float = 0.0
    descricao: str = ""
    observacao: str = ""
    criado_em: datetime

    model_config = ConfigDict(from_attributes=True)

class CaixaTurnoResumoResponse(BaseModel):
    turno_id: Optional[int] = None
    status: str
    operador_id: Optional[str] = None
    operador_nome: Optional[str] = None
    aberto_em: Optional[datetime] = None
    tempo_aberto_minutos: int = 0
    turno_esquecido: bool = False
    saldo_inicial: float = 0.0
    total_vendas: float = 0.0
    total_dinheiro: float = 0.0
    total_pix: float = 0.0
    total_cartao: float = 0.0
    total_sangrias: float = 0.0
    total_suprimentos: float = 0.0
    saldo_esperado_dinheiro: float = 0.0
    total_pedidos_pagos: int = 0
    comandas_abertas_count: int = 0
    pendencias_financeiras_count: int = 0
    pendencias_financeiras_turno_atual_count: int = 0
    pendencias_financeiras_anteriores_count: int = 0
    pendencias_financeiras_total: float = 0.0
    pendencias_financeiras_turno_atual_total: float = 0.0
    atividades_recentes: List[dict] = Field(default_factory=list)
    ultima_movimentacao: Optional[dict] = None
    resumo_dia: Optional[dict] = None

class FechamentoCaixaRequest(BaseModel):
    declarado_dinheiro: float
    declarado_cartao: float = 0.0
    declarado_pix: float = 0.0
    observacao: str = ""

class FechamentoCaixaResponse(BaseModel):
    turno_id: int
    status: str
    fechado_em: datetime
    fechado_por_nome: str
    declarado_dinheiro: float
    esperado_dinheiro: float
    diferenca_dinheiro: float
    declarado_cartao: float
    esperado_cartao: float
    diferenca_cartao: float
    declarado_pix: float
    esperado_pix: float
    diferenca_pix: float
    total_declarado: float
    total_esperado: float
    diferenca_total: float

class PagamentoRequest(BaseModel):
    valor: float = Field(gt=0)
    metodo: str  # "dinheiro" | "pix" | "cartao"
    item_ids: Optional[List[str]] = None  # Specific item IDs to settle if paying by item
    idempotency_key: str = Field(min_length=8, max_length=128)
    cliente_id: Optional[str] = None
    cpf_cliente: Optional[str] = None
    nome_cliente: Optional[str] = None
    origem: Optional[Literal["smartpos"]] = None

class PagamentoMesaRequest(PagamentoRequest):
    """Baixa monetária atômica de todas as comandas abertas de uma mesa."""

    valor: float = Field(gt=0)
    idempotency_key: str = Field(min_length=8, max_length=128)
    incluir_taxa_servico: bool = True
    item_ids: Optional[List[str]] = None

class PagamentoResponse(BaseModel):
    id: str
    comanda_id: str
    turno_id: int
    valor: float
    metodo: str
    status: str
    idempotency_key: Optional[str] = None
    item_ids: Optional[List[str]] = None
    cliente_id: Optional[str] = None
    cpf_cliente: Optional[str] = None
    nome_cliente: Optional[str] = None
    nsu_cartao: Optional[str] = None
    chave_nfe_emitida: Optional[str] = None
    criado_em: datetime

    model_config = ConfigDict(from_attributes=True)

class CaixaTurnoDetalhe(CaixaTurnoResponse):
    movimentacoes: List[CaixaMovimentacaoResponse] = []
    pagamentos: List[PagamentoResponse] = []
    total_esperado_dinheiro: float = 0.0
    total_esperado_pix: float = 0.0
    total_esperado_cartao: float = 0.0


# ----------------- WHITE-LABEL CONFIGURATION -----------------
class ConfiguracaoRestauranteResponse(BaseModel):
    cardapio_teste_disponivel: bool = False
    operation_profile: str = "generic"
    id: int
    restaurante_id: int
    nicho: str
    mapa_mesas_ativo: bool
    delivery_ativo: bool
    tipos_pedido_ativos: Optional[List[Literal["consumo_local", "retirada", "delivery"]]] = None

    @field_validator("tipos_pedido_ativos", mode="before")
    @classmethod
    def normalize_legacy_order_types(cls, value):
        return normalize_active_order_types(value)

    taxa_servico_ativa: bool
    taxa_servico_padrao: float

    @field_validator("taxa_servico_padrao", mode="before")
    @classmethod
    def default_legacy_service_tax(cls, value):
        return 10.0 if value is None else value

    meta_mensal: Optional[float] = 0.0
    unificar_vias_delivery: bool

    @field_validator("unificar_vias_delivery", mode="before")
    @classmethod
    def default_legacy_delivery_printing(cls, value):
        return False if value is None else value

    impressao_nome_restaurante: Optional[str] = None
    impressao_nome_posicao: Literal["cabecalho", "rodape", "oculto"] = "cabecalho"
    impressao_mensagem_rodape: Optional[str] = None
    impressao_mostrar_descricao: bool = True
    modo_exclusivo_salao: bool
    perm_garcom_delivery: bool
    perm_garcom_editar: bool
    perm_garcom_taxas: bool
    perm_garcom_cancelar: bool
    perm_garcom_status: bool
    perm_garcom_abrir_vazia: bool
    perm_garcom_print: bool
    perm_garcom_fechar: bool
    perm_garcom_desconto: bool
    perm_garcom_acrescimo: bool
    perm_garcom_pessoas: bool
    perm_garcom_transferir_mesa: bool
    perm_garcom_transferir_item: bool
    perm_garcom_chamar: bool
    perm_garcom_ociosas: bool
    pedido_minimo: Optional[float] = 0.0
    pedido_minimo_retirada: bool = False
    frete_gratis_valor: Optional[float] = 0.0
    tipo_taxa_entrega: Optional[str] = "fixa"
    taxa_entrega_fixa: Optional[float] = None
    tabela_taxas_bairros: Optional[list] = []
    tabela_taxas_km: Optional[list] = []
    delivery_origin_configured: bool = False
    plano: Optional[str] = "pocket"
    plano_efetivo: Optional[str] = "pocket"
    plano_modo_teste: bool = False
    entitlements: Optional[dict[str, bool]] = None

    model_config = ConfigDict(from_attributes=True)


class DeliveryOriginUpdate(BaseModel):
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)

    @model_validator(mode="after")
    def reject_zero_coordinates(self):
        if self.latitude == 0 and self.longitude == 0:
            raise ValueError("As coordenadas do restaurante não podem ser 0,0.")
        return self

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class ConfiguracaoRestauranteUpdate(BaseModel):
    nicho: Optional[str] = None
    mapa_mesas_ativo: Optional[bool] = None
    delivery_ativo: Optional[bool] = None
    tipos_pedido_ativos: Optional[List[Literal["consumo_local", "retirada", "delivery"]]] = None
    pedido_minimo: Optional[float] = None
    pedido_minimo_retirada: Optional[bool] = None
    frete_gratis_valor: Optional[float] = None
    tipo_taxa_entrega: Optional[str] = None
    taxa_entrega_fixa: Optional[float] = None
    tabela_taxas_bairros: Optional[list] = None
    tabela_taxas_km: Optional[list] = None
    taxa_servico_ativa: Optional[bool] = None
    taxa_servico_padrao: Optional[float] = None
    meta_mensal: Optional[float] = None
    unificar_vias_delivery: Optional[bool] = None
    impressao_nome_restaurante: Optional[str] = Field(default=None, max_length=80)
    impressao_nome_posicao: Optional[
        Literal["cabecalho", "rodape", "oculto"]
    ] = None
    impressao_mensagem_rodape: Optional[str] = Field(
        default=None,
        max_length=160,
    )
    impressao_mostrar_descricao: Optional[bool] = None
    modo_exclusivo_salao: Optional[bool] = None
    perm_garcom_delivery: Optional[bool] = None
    perm_garcom_editar: Optional[bool] = None
    perm_garcom_taxas: Optional[bool] = None
    perm_garcom_cancelar: Optional[bool] = None
    perm_garcom_status: Optional[bool] = None
    perm_garcom_abrir_vazia: Optional[bool] = None
    perm_garcom_print: Optional[bool] = None
    perm_garcom_fechar: Optional[bool] = None
    perm_garcom_desconto: Optional[bool] = None
    perm_garcom_acrescimo: Optional[bool] = None
    perm_garcom_pessoas: Optional[bool] = None
    perm_garcom_transferir_mesa: Optional[bool] = None
    perm_garcom_transferir_item: Optional[bool] = None
    perm_garcom_chamar: Optional[bool] = None
    perm_garcom_ociosas: Optional[bool] = None

    model_config = ConfigDict(extra="forbid")


class InsumoResponse(BaseModel):
    id: str
    nome: str
    estoque_atual: float
    estoque_minimo: float
    estoque_maximo: float
    unidade_medida: str
    preco_medio_custo: float

    model_config = ConfigDict(from_attributes=True)


class ConfigFidelizacaoResponse(BaseModel):
    id: int
    ativo: bool
    tipo_recompensa: str
    taxa_conversao: float
    valor_ponto_em_dinheiro: float

    model_config = ConfigDict(from_attributes=True)


class HistoricoFidelidadeResponse(BaseModel):
    id: int
    cliente_telefone: str
    tipo_movimentacao: str
    valor_delta: float
    comanda_id: Optional[str] = None
    criado_em: datetime

    model_config = ConfigDict(from_attributes=True)


class MotoboyCreate(BaseModel):
    nome: str
    telefone: str
    ativo: Optional[bool] = True


class MotoboyResponse(BaseModel):
    id: int
    nome: str
    telefone: str
    ativo: bool
    usuario_id: Optional[str] = None

    model_config = ConfigDict(from_attributes=True)


class DistribuidorResponse(BaseModel):
    id: str
    nome_fantasia: str
    razao_social: Optional[str] = None
    cnpj: Optional[str] = None
    lead_time_dias: int

    model_config = ConfigDict(from_attributes=True)


class ItemNotaEntradaResponse(BaseModel):
    id: int
    nota_id: str
    insumo_id: str
    quantidade: float
    preco_unitario: float
    insumo: Optional[InsumoResponse] = None

    model_config = ConfigDict(from_attributes=True)


class NotaEntradaResponse(BaseModel):
    id: str
    chave_acesso: Optional[str] = None
    numero_nota: str
    data_emissao: Optional[str] = None
    distribuidor_id: str
    valor_total: float
    distribuidor: Optional[DistribuidorResponse] = None
    itens: Optional[list[ItemNotaEntradaResponse]] = None

    model_config = ConfigDict(from_attributes=True)


# ─── SCHEMAS EXPANDIDOS DE ESTOQUE ───────────────────────────────────────────
class ItemEntradaEstoqueCreate(BaseModel):
    insumo_id: str
    insumo_nome: Optional[str] = None
    quantidade: float
    unidade_medida: str = "un"
    custo_unitario: float

class EntradaEstoqueManualCreate(BaseModel):
    distribuidor_id: Optional[str] = None
    distribuidor_nome_fantasia: Optional[str] = None
    distribuidor_cnpj: Optional[str] = None
    numero_documento: Optional[str] = None
    data_emissao: Optional[str] = None
    observacao: str = ""
    itens: list[ItemEntradaEstoqueCreate]

class ItemEntradaEstoqueResponse(BaseModel):
    id: int
    entrada_id: str
    insumo_id: str
    quantidade: float
    unidade_medida: str
    custo_unitario: float
    subtotal: float
    insumo: Optional[InsumoResponse] = None

    model_config = ConfigDict(from_attributes=True)

class EntradaEstoqueResponse(BaseModel):
    id: str
    numero_documento: Optional[str] = None
    data_emissao: Optional[str] = None
    observacao: str
    valor_total: float
    tipo_entrada: str
    distribuidor_id: Optional[str] = None
    distribuidor: Optional[DistribuidorResponse] = None
    created_at: datetime
    itens: list[ItemEntradaEstoqueResponse] = []

    model_config = ConfigDict(from_attributes=True)

class MovimentacaoEstoqueCreate(BaseModel):
    insumo_id: str
    tipo: str  # perda | ajuste_positivo | ajuste_negativo
    quantidade: float
    motivo: str
    observacao: str = ""

class MovimentacaoEstoqueResponse(BaseModel):
    id: int
    insumo_id: str
    tipo: str
    quantidade: float
    saldo_anterior: float
    saldo_posterior: float
    custo_unitario: float
    motivo: str
    observacao: str
    origem: str
    referencia_id: Optional[str] = None
    usuario_id: Optional[str] = None
    created_at: datetime
    insumo: Optional[InsumoResponse] = None

    model_config = ConfigDict(from_attributes=True)

class ItemContagemEstoqueCreate(BaseModel):
    insumo_id: str
    quantidade_contada: float

class SessaoContagemEstoqueCreate(BaseModel):
    observacao: str = ""
    status: str = "rascunho"  # rascunho | confirmada
    itens: list[ItemContagemEstoqueCreate]

class ItemContagemEstoqueResponse(BaseModel):
    id: int
    contagem_id: str
    insumo_id: str
    quantidade_sistema: float
    quantidade_contada: float
    diferenca: float
    ajustado: bool
    insumo: Optional[InsumoResponse] = None

    model_config = ConfigDict(from_attributes=True)

class SessaoContagemEstoqueResponse(BaseModel):
    id: str
    status: str
    observacao: str
    usuario_id: Optional[str] = None
    created_at: datetime
    confirmada_em: Optional[datetime] = None
    itens: list[ItemContagemEstoqueResponse] = []

    model_config = ConfigDict(from_attributes=True)


# ----------------- CONFIGURAÇÕES WHITELABEL DO RESTAURANTE -----------------
class MenuAppearance(BaseModel):
    model_config = ConfigDict(extra="forbid")
    fonte: Literal["display", "serif", "inter"] = "display"
    raio: Literal[8, 16, 24] = 16
    capa: Literal["foto", "cor"] = "foto"
    entrega_minutos: int | None = Field(default=None, ge=1, le=720, strict=True)


class RestauranteConfigResponse(BaseModel):
    id: int
    nome: str
    slug: Optional[str] = None
    logo_url: Optional[str] = None
    banner_url: Optional[str] = None
    cardapio_logo_path: Optional[str] = None
    cardapio_banner_path: Optional[str] = None
    subtitulo: Optional[str] = None
    sobre_nos: Optional[str] = None
    endereco: Optional[str] = None
    google_maps_url: Optional[str] = None
    latitude: Optional[Union[float, str]] = None
    longitude: Optional[Union[float, str]] = None
    status_override: Optional[str] = "Automático"
    socials: Optional[Any] = None
    horarios_funcionamento: Optional[Any] = None
    formas_pagamento_aceitas: Optional[Any] = None
    cor_primaria: Optional[str] = "#00b894"
    tema_cardapio: MenuAppearance | None = None
    cor_fundo: Optional[str] = "#090a0f"

    model_config = ConfigDict(from_attributes=True)

class RestauranteConfigUpdate(BaseModel):
    nome: Optional[str] = None
    slug: Optional[str] = None
    logo_url: Optional[str] = None
    banner_url: Optional[str] = None
    subtitulo: Optional[str] = None
    sobre_nos: Optional[str] = None
    endereco: Optional[str] = None
    google_maps_url: Optional[str] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    status_override: Optional[str] = None
    socials: Optional[Any] = None
    horarios_funcionamento: Optional[Any] = None
    formas_pagamento_aceitas: Optional[Any] = None
    cor_primaria: Optional[str] = None
    tema_cardapio: MenuAppearance | None = None
    cor_fundo: Optional[str] = None


# ----------------- PEDIDOS CARDAPIO DIGITAL -----------------
class CardapioPublicBenefitsResponse(BaseModel):
    coupons: bool = False
    loyalty: bool = False
    cashback: bool = False


class CardapioPublicRestaurantResponse(BaseModel):
    id: int
    nome: str
    slug: Optional[str] = None
    logo_url: Optional[str] = None
    banner_url: Optional[str] = None
    subtitulo: Optional[str] = None
    sobre_nos: Optional[str] = None
    endereco: Optional[str] = None
    google_maps_url: Optional[str] = None
    status_override: Optional[str] = "Automático"
    aceitando_pedidos: bool = True
    aceitando_agendamentos: bool = False
    motivo_indisponibilidade: Optional[str] = None
    origem_disponibilidade: str = "automatic"
    proxima_abertura: Optional[str] = None
    proxima_abertura_texto: Optional[str] = None
    socials: Optional[Any] = None
    horarios_funcionamento: Optional[Any] = None
    formas_pagamento_aceitas: Optional[Any] = None
    pagamento_online_ativo: bool = False
    documento_pix_obrigatorio: bool = False
    pix_proprio: bool = False
    conta_cliente_obrigatoria: bool = False
    avisos_whatsapp_disponiveis: bool = False
    beneficios: CardapioPublicBenefitsResponse = Field(default_factory=CardapioPublicBenefitsResponse)
    tipos_pedido_ativos: Optional[List[Literal["consumo_local", "retirada", "delivery"]]] = None

    @field_validator("tipos_pedido_ativos", mode="before")
    @classmethod
    def normalize_legacy_order_types(cls, value):
        return normalize_active_order_types(value)

    delivery_ativo: bool = True
    cor_primaria: Optional[str] = "#00b894"
    tema_cardapio: MenuAppearance | None = None
    cor_fundo: Optional[str] = "#090a0f"
    pedido_minimo: Optional[float] = 0.0
    pedido_minimo_retirada: bool = False
    frete_gratis_valor: Optional[float] = 0.0
    tipo_taxa_entrega: Optional[str] = "fixa"
    taxa_entrega_fixa: Optional[float] = None
    tabela_taxas_bairros: Optional[Any] = []
    tabela_taxas_km: Optional[Any] = []
    taxa_entrega_padrao: Optional[float] = None
    cardapio_ativo_id: Optional[str] = None
    cardapio_ativo_nome: Optional[str] = None
    # None = automatic suggestions, ordered SKU IDs = manually selected in the cart.
    recomendacoes_sacola_ids: Optional[List[str]] = None
    destaque_cardapio_produto_id: Optional[str] = None


class CardapioPublicCategoryResponse(BaseModel):
    id: str
    nome: str


class CardapioPublicProductResponse(BaseModel):
    familia_id: Optional[str] = None
    familia_nome: Optional[str] = None
    familia_descricao: Optional[str] = None
    familia_eixo: Optional[str] = None
    familia_imagem: Optional[str] = None
    variacao_rotulo: Optional[str] = None
    marmitaria: bool = False
    revisao_checkout: str | None = None
    id: str
    nome: str
    descricao: str = ""
    preco: float
    destaque: bool = False
    selo: Optional[str] = None
    preco_promocional: Optional[float] = None
    em_oferta: bool = False
    oferta_selo: Optional[str] = None
    oferta_fim_em: Optional[str] = None
    oferta_id: Optional[str] = None
    oferta_nome: Optional[str] = None
    imagem_url: str = ""
    imagens_galeria: List[str] = Field(default_factory=list)
    categoria_id: str
    cardapio_id: Optional[str] = None
    grupos_modificadores: Optional[List[Any]] = Field(default_factory=list)


class CardapioPublicResponse(BaseModel):
    restaurante: CardapioPublicRestaurantResponse
    categorias: List[CardapioPublicCategoryResponse]
    produtos: List[CardapioPublicProductResponse]
    produtos_promocionais: List[CardapioPublicProductResponse] = Field(default_factory=list)
    promocoes: List[dict] = Field(default_factory=list)
    promocao_composicao_explicita: bool = False
    revisao_checkout_versao: Literal[1] | None = None
    modo_homologacao_qa: bool = False


class DeliveryFeeQuoteRequest(BaseModel):
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    subtotal: float = Field(default=0.0, ge=0, le=1_000_000)

    @model_validator(mode="after")
    def reject_zero_coordinates(self):
        if self.latitude == 0 and self.longitude == 0:
            raise ValueError("As coordenadas não podem ser 0,0.")
        return self

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class DeliveryFeeQuoteResponse(BaseModel):
    available: bool = True
    fee: float
    distance_km: Optional[float] = None
    used_fallback: bool = False
    free_shipping: bool = False
    message: Optional[str] = None


class CustomerOtpRequest(BaseModel):
    restaurante_id: int = Field(gt=0)
    telefone: str = Field(min_length=10, max_length=20)

    @field_validator("telefone")
    @classmethod
    def normalize_phone(cls, value: str) -> str:
        phone = "".join(character for character in value if character.isdigit())
        if len(phone) not in {10, 11}:
            raise ValueError("Telefone do cliente deve conter DDD e 10 ou 11 dígitos.")
        return phone

    model_config = ConfigDict(extra="forbid")


class CustomerOtpVerify(CustomerOtpRequest):
    codigo: str = Field(pattern=r"^\d{6}$")
    nome: str = Field(min_length=2, max_length=100)
    endereco: str = Field(default="", max_length=300)

    @field_validator("nome")
    @classmethod
    def normalize_name(cls, value: str) -> str:
        name = " ".join(value.strip().split())
        if len(name) < 2:
            raise ValueError("Nome do cliente inválido.")
        return name

    @field_validator("endereco")
    @classmethod
    def normalize_address(cls, value: str) -> str:
        return value.strip()


class CustomerProfileResponse(BaseModel):
    id: str
    nome: str
    telefone: str
    email: Optional[str] = None
    endereco: str = ""
    saldo_pontos: int = 0
    saldo_cashback: float = 0.0
    email_verificado: bool = False
    telefone_verificado: bool = False


class CustomerRegistrationRequest(BaseModel):
    restaurante_id: int = Field(gt=0)
    nome: str = Field(min_length=2, max_length=100)
    email: str = Field(min_length=5, max_length=150)
    senha: str = Field(min_length=8, max_length=128)
    telefone: str = Field(min_length=10, max_length=20)
    endereco: Optional[str] = Field(default="", max_length=300)

    @field_validator("nome")
    @classmethod
    def normalize_name(cls, value: str) -> str:
        name = " ".join(value.strip().split())
        if len(name) < 2:
            raise ValueError("Nome do cliente inválido.")
        return name

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str) -> str:
        email = value.strip().lower()
        if "@" not in email or "." not in email:
            raise ValueError("E-mail inválido.")
        return email

    @field_validator("telefone")
    @classmethod
    def normalize_phone(cls, value: str) -> str:
        phone = "".join(character for character in value if character.isdigit())
        if len(phone) not in {10, 11}:
            raise ValueError("Telefone do cliente deve conter DDD e 10 ou 11 dígitos.")
        return phone

    @field_validator("endereco")
    @classmethod
    def normalize_address(cls, value: Optional[str]) -> str:
        return (value or "").strip()

    model_config = ConfigDict(extra="forbid")


class CustomerRegistrationConfirm(BaseModel):
    token: str = Field(min_length=20, max_length=256)
    model_config = ConfigDict(extra="forbid")


class CustomerRegistrationPhoneConfirm(CustomerRegistrationConfirm):
    codigo: str = Field(pattern=r"^\d{6}$")


class CustomerRegisterRequest(CustomerRegistrationRequest):
    codigo: str = Field(pattern=r"^\d{6}$")


class CustomerLoginRequest(BaseModel):
    restaurante_id: int
    email: str = Field(min_length=5, max_length=150)
    senha: str = Field(min_length=1, max_length=128)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str) -> str:
        email = value.strip().lower()
        if "@" not in email or "." not in email:
            raise ValueError("E-mail inválido.")
        return email


class CustomerSessionResponse(BaseModel):
    access_token: str
    token_type: Literal["customer"] = "customer"
    cliente: CustomerProfileResponse


class CustomerProfileUpdate(BaseModel):
    nome: str = Field(min_length=2, max_length=100)
    endereco: str = Field(default="", max_length=300)

    @field_validator("nome")
    @classmethod
    def normalize_name(cls, value: str) -> str:
        name = " ".join(value.strip().split())
        if len(name) < 2:
            raise ValueError("Nome do cliente inválido.")
        return name

    @field_validator("endereco")
    @classmethod
    def normalize_address(cls, value: str) -> str:
        return value.strip()

    model_config = ConfigDict(extra="forbid")


class CardapioItemPedido(BaseModel):
    produto_id: str = Field(min_length=1, max_length=128)
    quantidade: int = Field(gt=0, le=100)
    observacao: str = Field(default="", max_length=500)
    cliente_nome: Optional[str] = Field(default=None, max_length=100)
    modificador_ids: Optional[List[str]] = Field(default_factory=list, max_length=100)

    model_config = ConfigDict(extra="forbid")

class CardapioPedidoCreate(BaseModel):
    restaurante_id: int = Field(gt=0)
    promocao_id: Optional[str] = Field(default=None, min_length=1, max_length=64)
    promocao_item_indices: Optional[List[int]] = Field(default=None, min_length=1, max_length=25)
    promocao_preco_esperado: Optional[Decimal] = Field(default=None, ge=0, le=100000, max_digits=8, decimal_places=2)
    itens: List[CardapioItemPedido] = Field(min_length=1, max_length=100)
    cliente_nome: str = Field(min_length=2, max_length=100)
    cliente_telefone: str = Field(min_length=10, max_length=20)
    whatsapp_status_opt_in: bool = Field(default=False, strict=True)  # Opt-in explícito deste pedido
    endereco_entrega: str = Field(default="", max_length=300)
    address_snapshot: Optional[DeliveryAddressSnapshotSchema] = None
    taxa_entrega: float = Field(default=0.0, ge=0, le=10_000)
    forma_pagamento: Literal["na_entrega", "online"] = "na_entrega"
    forma_pagamento_detalhe: Optional[str] = Field(default="dinheiro", max_length=50)
    cliente_email: Optional[str] = Field(default=None, max_length=254)
    cliente_documento: Optional[str] = Field(default=None, pattern=r"^([0-9]{11}|[0-9]{14})$")
    troco_para: Optional[float] = Field(default=None, ge=0)
    bairro: Optional[str] = Field(default=None, max_length=100)
    cupom_codigo: Optional[str] = Field(default=None, max_length=50)
    usar_cashback: bool = Field(default=False)
    tipo_pedido: Literal["delivery", "retirada", "consumo_local"] = "delivery"
    idempotency_key: Optional[str] = Field(default=None, max_length=128)
    total_esperado_centavos: Optional[int] = Field(default=None, strict=True, ge=0)
    revisao_checkout: CheckoutReview | None = None

    @field_validator("cliente_nome")
    @classmethod
    def validate_customer_name(cls, value: str) -> str:
        name = value.strip()
        if len(name) < 2:
            raise ValueError("Nome do cliente inválido.")
        return name

    @field_validator("cliente_telefone")
    @classmethod
    def validate_customer_phone(cls, value: str) -> str:
        phone = "".join(character for character in value if character.isdigit())
        if len(phone) < 10 or len(phone) > 11:
            raise ValueError("Telefone do cliente deve conter DDD e 10 ou 11 dígitos.")
        return phone

    @field_validator("endereco_entrega")
    @classmethod
    def normalize_delivery_address(cls, value: str) -> str:
        return value.strip()

    @field_validator("cliente_email")
    @classmethod
    def normalize_customer_email(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        email = value.strip().lower()
        if not email or email.count("@") != 1 or "." not in email.split("@", 1)[1]:
            raise ValueError("E-mail do cliente inválido.")
        return email

    model_config = ConfigDict(extra="forbid")


# ─── SCHEMAS DE CUPONS & CAMPANHAS ───────────────────────────────────────────
class CupomCreate(BaseModel):
    codigo: str = Field(min_length=3, max_length=50)
    tipo_desconto: Literal["porcentagem", "fixo"] = "porcentagem"
    valor_desconto: float = Field(gt=0)
    valor_minimo_pedido: Optional[float] = Field(default=0.0, ge=0)
    limite_usos: Optional[int] = Field(default=None, gt=0)
    valido_ate: Optional[datetime] = None
    apenas_primeira_compra: bool = False
    ativo: bool = True
    cliente_id: Optional[str] = None

    @field_validator("codigo")
    @classmethod
    def normalize_code(cls, value: str) -> str:
        return value.strip().upper()


class CupomResponse(BaseModel):
    id: str
    codigo: str
    tipo_desconto: str
    valor_desconto: float
    valor_minimo_pedido: float
    limite_usos: Optional[int] = None
    usos_atuais: int = 0
    valido_ate: Optional[datetime] = None
    apenas_primeira_compra: bool = False
    ativo: bool = True
    cliente_id: Optional[str] = None
    criado_em: datetime

    model_config = ConfigDict(from_attributes=True)


class CupomValidateRequest(BaseModel):
    restaurante_id: int
    codigo: str
    subtotal: float
    telefone: Optional[str] = None


class CupomValidateResponse(BaseModel):
    valido: bool
    mensagem: str
    codigo: Optional[str] = None
    tipo_desconto: Optional[str] = None
    valor_desconto: Optional[float] = None
    desconto_calculado: Optional[float] = 0.0


# ─── SCHEMAS DE GRUPOS DE MODIFICADORES & COMPLEMENTOS ─────────────────────────
class OpcaoModificadorCreate(BaseModel):
    id: Optional[str] = None
    nome: str = Field(min_length=1, max_length=110)
    preco_adicional: float = Field(default=0.0, ge=0)
    ativo: bool = True


class OpcaoModificadorResponse(BaseModel):
    opcao_origem_id: Optional[str] = None
    id: str
    grupo_id: str
    nome: str
    preco_adicional: float
    ativo: bool

    model_config = ConfigDict(from_attributes=True)


MeioAMeioPricingRule = Literal["maior_preco", "media", "soma"]


class GrupoModificadorCreate(BaseModel):
    nome: str = Field(min_length=1, max_length=100)
    min_selecoes: int = Field(default=0, ge=0)
    max_selecoes: int = Field(default=1, ge=1)
    tipo: Literal["obrigatorio", "opcional", "meio_a_meio"] = "opcional"
    regra_preco_meio_a_meio: MeioAMeioPricingRule = "maior_preco"
    opcoes: Optional[List[OpcaoModificadorCreate]] = Field(default_factory=list)
    produto_ids: Optional[List[str]] = Field(default_factory=list)


class GrupoModificadorResponse(BaseModel):
    id: str
    nome: str
    min_selecoes: int
    max_selecoes: int
    tipo: str
    regra_preco_meio_a_meio: str = "maior_preco"
    opcoes: List[OpcaoModificadorResponse] = []
    produto_ids: List[str] = []

    model_config = ConfigDict(from_attributes=True)
