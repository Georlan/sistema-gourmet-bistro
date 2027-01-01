from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Column,
    DateTime,
    Float,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    JSON,
    Numeric,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
    event,
    func,
    text,
)
from sqlalchemy.orm import relationship
from sqlalchemy.ext.hybrid import hybrid_property
import datetime
import uuid
from .database import Base, current_restaurante_id
from .crypt import decrypt_field, encrypt_field, pii_lookup_hash

class Restaurante(Base):
    __tablename__ = "restaurantes"
    __table_args__ = (
        CheckConstraint(
            "saas_status IN ('active', 'suspended')",
            name="ck_restaurantes_saas_status",
        ),
        CheckConstraint(
            "billing_mode IN ('subscription', 'legacy')",
            name="ck_restaurantes_billing_mode",
        ),
    )
    
    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    nome = Column(String, nullable=False)
    plano = Column(String, default="pocket", nullable=False)
    slug = Column(String, nullable=True)
    billing_mode = Column(String(20), default="subscription", server_default="subscription", nullable=False)
    logo_url = Column(String, nullable=True)
    banner_url = Column(String, nullable=True)
    cardapio_logo_path = Column(String, nullable=True)
    cardapio_banner_path = Column(String, nullable=True)
    subtitulo = Column(String, nullable=True)
    sobre_nos = Column(String, nullable=True)
    endereco = Column(String, nullable=True)
    google_maps_url = Column(String, nullable=True)
    latitude = Column(Float, nullable=True)
    longitude = Column(Float, nullable=True)
    status_override = Column(String, default="Automático")
    saas_status = Column(String(20), default="active", server_default="active", nullable=False)
    account_type = Column(String(24), default="real", server_default="real", nullable=False)
    print_destination_routing = Column(JSON, nullable=True)  # explicit opt-in; absent = legacy
    socials = Column(JSON, nullable=True)
    horarios_funcionamento = Column(JSON, nullable=True)
    formas_pagamento_aceitas = Column(JSON, nullable=True)
    cor_primaria = Column(String, default="#00b894")
    cor_fundo = Column(String, default="#090a0f")
    tema_cardapio = Column(JSON, nullable=True)


class Usuario(Base):
    __tablename__ = "usuarios"
    __table_args__ = (
        UniqueConstraint('restaurante_id', 'id', name='uq_usuarios_restaurante_id_id'),
        CheckConstraint(
            "cargo IN ('admin', 'superadmin', 'caixa', 'garcom', 'atendente', 'gerente', 'cozinha', 'motoboy')",
            name="ck_usuarios_cargo",
        ),
        CheckConstraint(
            "status IS NULL OR status IN ('pendente_ativacao', 'ativo', 'inativo')",
            name="ck_usuarios_status",
        ),
        UniqueConstraint(
            "restaurante_id",
            "email",
            name="uq_usuarios_restaurante_email",
        ),
        UniqueConstraint(
            "restaurante_id",
            "telefone",
            name="uq_usuarios_restaurante_telefone",
        ),
    )
    
    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    nome = Column(String(100), nullable=False)
    telefone = Column(String(50), index=True, nullable=True)
    email = Column(String(100), index=True, nullable=True)
    cargo = Column(String(20), nullable=False, default="garcom")  # 'caixa' | 'garcom' | 'atendente' | 'gerente' | 'cozinha' | 'motoboy' | 'admin'
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id", ondelete="CASCADE"), default=lambda: current_restaurante_id.get(), nullable=False)
    senha_hash = Column(String(255), nullable=True)
    removed_at = Column(DateTime(timezone=True), nullable=True)
    token_convite = Column(String, nullable=True)
    token_expira_em = Column(DateTime(timezone=True), nullable=True)
    qa_access_expires_at = Column(DateTime(timezone=True), nullable=True)
    status = Column(String(20), default="pendente_ativacao")  # 'pendente_ativacao' | 'ativo' | 'inativo'
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.datetime.now(datetime.timezone.utc))

    @hybrid_property
    def role(self):
        return self.cargo

    @role.setter
    def role(self, value):
        self.cargo = value

    @hybrid_property
    def tenant_id(self):
        return self.restaurante_id

    @tenant_id.setter
    def tenant_id(self, value):
        self.restaurante_id = value

    @tenant_id.expression
    def tenant_id(cls):
        return cls.restaurante_id


    @role.expression
    def role(cls):
        return cls.cargo

    @hybrid_property
    def usuario(self):
        return self.email or self.telefone

    @usuario.setter
    def usuario(self, value):
        if value and "@" in value:
            self.email = value
        else:
            self.telefone = value

    @usuario.expression
    def usuario(cls):
        return cls.email

    # Relationships
    comandas_abertas = relationship("Comanda", back_populates="criada_por")
    lancamentos_feitos = relationship("Lancamento", back_populates="garcom")
    motoboy_perfil = relationship("Motoboy", back_populates="usuario", uselist=False)


class RestaurantNetwork(Base):
    __tablename__ = 'restaurant_networks'
    __table_args__ = (UniqueConstraint('restaurante_id', 'id', name='uq_network_owner_id'),)
    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    restaurante_id = Column(Integer, ForeignKey('restaurantes.id', ondelete='RESTRICT'), default=lambda: current_restaurante_id.get(), nullable=False)
    nome = Column(String(120), nullable=False)


class RestaurantNetworkUnit(Base):
    __tablename__ = 'restaurant_network_units'
    __table_args__ = (
        ForeignKeyConstraint(['network_owner_id', 'network_id'], ['restaurant_networks.restaurante_id', 'restaurant_networks.id'], ondelete='RESTRICT'),
    )
    restaurante_id = Column(Integer, ForeignKey('restaurantes.id', ondelete='CASCADE'), primary_key=True, default=lambda: current_restaurante_id.get(), nullable=False)
    network_id = Column(String(36), nullable=False, index=True)
    network_owner_id = Column(Integer, nullable=False)


class RestaurantNetworkAccess(Base):
    __tablename__ = 'restaurant_network_access'
    __table_args__ = (
        ForeignKeyConstraint(['restaurante_id', 'usuario_id'], ['usuarios.restaurante_id', 'usuarios.id'], ondelete='CASCADE'),
        ForeignKeyConstraint(['destino_restaurante_id', 'destino_usuario_id'], ['usuarios.restaurante_id', 'usuarios.id'], ondelete='CASCADE'),
        UniqueConstraint('restaurante_id', 'usuario_id', 'destino_restaurante_id', name='uq_network_operator_destination'),
        CheckConstraint('restaurante_id != destino_restaurante_id', name='ck_network_access_different_unit'),
        Index('ix_network_access_operator', 'restaurante_id', 'usuario_id'),
    )
    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    restaurante_id = Column(Integer, default=lambda: current_restaurante_id.get(), nullable=False)
    usuario_id = Column(String, nullable=False)
    destino_restaurante_id = Column(Integer, nullable=False)
    destino_usuario_id = Column(String, nullable=False)
    network_id = Column(String(36), ForeignKey('restaurant_networks.id', ondelete='RESTRICT'), nullable=False)


class Cardapio(Base):
    __tablename__ = "cardapios"
    __table_args__ = (
        UniqueConstraint('restaurante_id', 'identificador', name='uq_cardapios_restaurante_identificador'),
        UniqueConstraint('restaurante_id', 'id', name='uq_cardapios_restaurante_id'),
        Index('ix_cardapios_tenant', 'restaurante_id'),
    )

    id = Column(String(36), primary_key=True)
    restaurante_id = Column(
        Integer,
        ForeignKey("restaurantes.id", ondelete="CASCADE"),
        default=lambda: current_restaurante_id.get(),
        nullable=False,
        index=True,
    )
    nome = Column(String(64), nullable=False)
    identificador = Column(String(32), nullable=False)
    descricao = Column(String(255), nullable=True, default="")
    ordem_exibicao = Column(Integer, nullable=False, default=0)
    criado_em = Column(DateTime, default=datetime.datetime.utcnow, nullable=False)
    atualizado_em = Column(DateTime, default=datetime.datetime.utcnow, onupdate=datetime.datetime.utcnow, nullable=False)

    # Relationships
    produtos = relationship("Produto", back_populates="cardapio", overlaps="categoria,produtos")


class Categoria(Base):
    __tablename__ = "categorias"
    __table_args__ = (
        UniqueConstraint('restaurante_id', 'id', name='uq_categorias_restaurante_id_negocio'),
        UniqueConstraint('restaurante_id', 'nome', name='uq_categorias_restaurante_nome'),
    )

    pk = Column(Integer, primary_key=True, autoincrement=True)
    id = Column(String, nullable=False, index=True)  # Chave de negócio, ex: "cat-hamburgueres-bovinos"
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False)
    nome = Column(String, nullable=False)
    marmitaria_tamanho = Column(Boolean, nullable=False, default=False, server_default="false")
    destino_impressao = Column(String, default="COZINHA")  # "COZINHA" | "BAR" | "NENHUM"
    ordem_exibicao = Column(Integer, nullable=True, default=None)
    
    # Relationships
    produtos = relationship("Produto", back_populates="categoria")
    observacoes_predefinidas = relationship("ObservacaoPredefinida", back_populates="categoria")


class ProdutoFamilia(Base):
    """One visual offer containing purchasable SKUs, scoped to one tenant."""

    __tablename__ = "produto_familias"
    __table_args__ = (
        UniqueConstraint("restaurante_id", "id", name="uq_produto_familias_tenant_id"),
        ForeignKeyConstraint(
            ["restaurante_id", "categoria_id"],
            ["categorias.restaurante_id", "categorias.id"],
            name="fk_produto_familias_categoria_tenant",
            ondelete="RESTRICT",
        ),
        ForeignKeyConstraint(
            ["restaurante_id", "cardapio_id"],
            ["cardapios.restaurante_id", "cardapios.id"],
            name="fk_produto_familias_cardapio_tenant",
            ondelete="RESTRICT",
        ),
        CheckConstraint("eixo IN ('tamanho', 'sabor', 'outra')", name="ck_produto_familias_eixo"),
    )
    id = Column(String(36), primary_key=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id", ondelete="RESTRICT"), default=lambda: current_restaurante_id.get(), nullable=False)
    nome = Column(String(160), nullable=False)
    descricao = Column(Text, nullable=False, default="")
    eixo = Column(String(20), nullable=False)
    categoria_id = Column(String, nullable=False)
    cardapio_id = Column(String(36), nullable=True)
    imagem = Column(Text, nullable=False, default="")


class ProdutoFamiliaGrupoModificador(Base):
    """A reusable customization group selected once for an entire product family.

    Variant-specific quantity limits remain in ProdutoGrupoModificador. The
    SKU itself, never this family link, is the item sold and priced.
    """

    __tablename__ = "produto_familia_grupo_modificadores"
    __table_args__ = (
        ForeignKeyConstraint(
            ["restaurante_id", "familia_id"],
            ["produto_familias.restaurante_id", "produto_familias.id"],
            name="fk_produto_familia_grupo_familia_tenant",
            ondelete="CASCADE",
        ),
    )

    restaurante_id = Column(
        Integer, ForeignKey("restaurantes.id"), primary_key=True,
        default=lambda: current_restaurante_id.get(), nullable=False,
    )
    familia_id = Column(String(36), primary_key=True)
    grupo_id = Column(
        String, ForeignKey("grupo_modificadores.id", ondelete="CASCADE"),
        primary_key=True,
    )


class Produto(Base):
    __tablename__ = "produtos"
    __table_args__ = (
        UniqueConstraint('restaurante_id', 'id', name='uq_produtos_restaurante_id_negocio'),
        UniqueConstraint('restaurante_id', 'marmitaria_tamanho', name='uq_produtos_tenant_marmitaria_tamanho'),
        ForeignKeyConstraint(
            ['restaurante_id', 'categoria_id'],
            ['categorias.restaurante_id', 'categorias.id'],
            name='fk_produtos_categoria_tenant',
            ondelete='RESTRICT',
        ),
        ForeignKeyConstraint(
            ['restaurante_id', 'cardapio_id'],
            ['cardapios.restaurante_id', 'cardapios.id'],
            name='fk_produtos_cardapio_tenant',
            ondelete='SET NULL',
        ),
        ForeignKeyConstraint(
            ['restaurante_id', 'familia_id'],
            ['produto_familias.restaurante_id', 'produto_familias.id'],
            name='fk_produtos_familia_tenant',
            ondelete='RESTRICT',
        ),
        CheckConstraint(
            "(familia_id IS NULL AND variacao_rotulo IS NULL) OR "
            "(familia_id IS NOT NULL AND variacao_rotulo IS NOT NULL AND length(trim(variacao_rotulo)) > 0)",
            name="ck_produtos_familia_rotulo",
        ),
        Index(
            "uq_produtos_tenant_familia_rotulo",
            "restaurante_id", "familia_id", "variacao_rotulo", unique=True,
        ),
        CheckConstraint(
            "preco >= 0",
            name="ck_produtos_preco_nonnegative_finite",
        ),
        Index(
            "ix_produtos_tenant_categoria_fk",
            "restaurante_id",
            "categoria_id",
        ).ddl_if(dialect="postgresql"),
        Index(
            "ix_produtos_tenant_cardapio_fk",
            "restaurante_id",
            "cardapio_id",
        ).ddl_if(dialect="postgresql"),
    )

    pk = Column(Integer, primary_key=True, autoincrement=True)
    id = Column(String, nullable=False, index=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False)
    cardapio_id = Column(String(36), nullable=True, index=True)
    nome = Column(String, nullable=False)
    categoria_id = Column(String, nullable=False)
    preco = Column(Numeric(14, 2, asdecimal=False), nullable=False)
    descricao = Column(String, default="")
    imagem = Column(String, default="")
    imagens_galeria = Column(JSON, default=list)  # Up to 3 product gallery URLs
    ativo = Column(Boolean, default=True)  # Toggle product availability
    somente_promocao = Column(Boolean, nullable=False, default=False, server_default='false')
    destaque = Column(Boolean, nullable=False, default=False, server_default='false')
    selo = Column(String(32), nullable=True, default=None)
    preco_promocional = Column(Numeric(14, 2, asdecimal=False), nullable=True, default=None)
    ordem_exibicao = Column(Integer, nullable=True, default=None)
    familia_id = Column(String(36), nullable=True)
    variacao_rotulo = Column(String(100), nullable=True)
    
    # Relationships
    categoria = relationship("Categoria", back_populates="produtos")
    cardapio = relationship("Cardapio", back_populates="produtos", foreign_keys=[restaurante_id, cardapio_id], overlaps="categoria,produtos")
    vinculos_cardapios_extras = relationship(
        "ProdutoCardapioExtra", cascade="all, delete-orphan", passive_deletes=True,
    )

    @property
    def cardapios_extras_ids(self):
        # The legacy primary menu remains the single-owner pointer for old clients.
        return sorted(link.cardapio_id for link in self.vinculos_cardapios_extras if link.cardapio_id != self.cardapio_id)

    marmitaria_tamanho = Column(String(100), nullable=True)
    ficha_tecnica = relationship(
        "ProdutoInsumo",
        back_populates="produto",
        cascade="all, delete-orphan",
    )


class ProdutoCardapioExtra(Base):
    """Vínculo de catálogo; preço, escolhas e identidade continuam no produto."""

    __tablename__ = "produto_cardapios_extras"
    __table_args__ = (
        ForeignKeyConstraint(
            ["restaurante_id", "produto_id"], ["produtos.restaurante_id", "produtos.id"],
            name="fk_produto_cardapios_extras_produto", ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["restaurante_id", "cardapio_id"], ["cardapios.restaurante_id", "cardapios.id"],
            name="fk_produto_cardapios_extras_cardapio", ondelete="CASCADE",
        ),
        Index("ix_produto_cardapios_extras_menu", "restaurante_id", "cardapio_id"),
    )
    restaurante_id = Column(Integer, primary_key=True)
    produto_id = Column(String, primary_key=True)
    cardapio_id = Column(String(36), primary_key=True)


class ProdutoInsumo(Base):
    """Quantidade de um ingrediente consumida por uma unidade vendida."""

    __tablename__ = "produto_insumos"
    __table_args__ = (
        UniqueConstraint(
            "restaurante_id",
            "produto_id",
            "insumo_id",
            name="uq_produto_insumos_tenant_produto_insumo",
        ),
        ForeignKeyConstraint(
            ["restaurante_id", "produto_id"],
            ["produtos.restaurante_id", "produtos.id"],
            name="fk_produto_insumos_produto_tenant",
            ondelete="CASCADE",
        ),
        CheckConstraint(
            "quantidade > 0",
            name="ck_produto_insumos_quantidade_positive_finite",
        ),
        Index(
            "ix_produto_insumos_tenant_produto",
            "restaurante_id",
            "produto_id",
        ),
    )

    id = Column(Integer, primary_key=True, autoincrement=True)
    restaurante_id = Column(
        Integer,
        ForeignKey("restaurantes.id"),
        default=lambda: current_restaurante_id.get(),
        nullable=False,
        index=True,
    )
    produto_id = Column(String, nullable=False)
    insumo_id = Column(String, ForeignKey("insumos.id", ondelete="RESTRICT"), nullable=False)
    quantidade = Column(Float, nullable=False)

    produto = relationship("Produto", back_populates="ficha_tecnica")
    insumo = relationship("Insumo")


class Mesa(Base):
    __tablename__ = "mesas"
    __table_args__ = (
        UniqueConstraint('restaurante_id', 'id', name='uq_mesas_restaurante_numero'),
    )

    pk = Column(Integer, primary_key=True, autoincrement=True)
    id = Column(Integer, nullable=False, index=True)  # Número visível: 1, 2, 3...
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False)
    capacidade = Column(Integer, nullable=False, default=4)
    nome = Column(String, nullable=True)  # Editable custom name (e.g. "Mesa VIP", "Varanda 1")
    # NOTA: ocupação é derivada via Comanda.mesa_id (WHERE fechada=False), não armazenada aqui.



class ObservacaoPredefinida(Base):
    __tablename__ = "observacoes_predefinidas"
    __table_args__ = (
        ForeignKeyConstraint(
            ['restaurante_id', 'categoria_id'],
            ['categorias.restaurante_id', 'categorias.id'],
            name='fk_observacoes_categoria_tenant',
            ondelete='CASCADE',
        ),
        Index(
            "ix_observacoes_tenant_categoria_fk",
            "restaurante_id",
            "categoria_id",
        ).ddl_if(dialect="postgresql"),
    )
    
    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False, index=True)
    categoria_id = Column(String, nullable=False)
    texto = Column(String, nullable=False)  # e.g., "Sem cebola", "Sem cheddar", "Pra viagem"
    
    # Relationships
    categoria = relationship("Categoria", back_populates="observacoes_predefinidas")


class Cupom(Base):
    __tablename__ = "cupons"
    
    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False, index=True)
    codigo = Column(String, nullable=False, index=True)
    tipo_desconto = Column(String, default="porcentagem")  # "porcentagem" | "fixo"
    valor_desconto = Column(Numeric(14, 2, asdecimal=False), nullable=False)
    valor_minimo_pedido = Column(Numeric(14, 2, asdecimal=False), default=0.0)
    limite_usos = Column(Integer, nullable=True)
    usos_atuais = Column(Integer, default=0)
    valido_ate = Column(DateTime, nullable=True)
    apenas_primeira_compra = Column(Boolean, default=False)
    ativo = Column(Boolean, default=True)
    cliente_id = Column(String, nullable=True)
    criado_em = Column(DateTime, default=lambda: datetime.datetime.now(datetime.timezone.utc))

    __table_args__ = (
        UniqueConstraint('restaurante_id', 'codigo', name='uq_cupons_restaurante_codigo'),
        CheckConstraint("valor_desconto >= 0", name="ck_cupons_valor_desconto_nonnegative"),
    )


class Comanda(Base):
    __tablename__ = "comandas"
    __table_args__ = (
        UniqueConstraint("restaurante_id", "id", name="uq_comandas_restaurante_id_id"),
        ForeignKeyConstraint(
            ['restaurante_id', 'mesa_id'],
            ['mesas.restaurante_id', 'mesas.id'],
            name='fk_comandas_mesa_tenant',
            ondelete='RESTRICT',
        ),
        ForeignKeyConstraint(
            ['restaurante_id', 'cliente_id'],
            ['clientes.restaurante_id', 'clientes.id'],
            name='fk_comandas_cliente_tenant',
            ondelete='RESTRICT',
        ),
        UniqueConstraint(
            'restaurante_id',
            'idempotency_key',
            name='uq_comandas_restaurante_idempotency',
        ),
        CheckConstraint(
            "valor_pago >= 0 AND (delivery_taxa IS NULL OR delivery_taxa >= 0)",
            name="ck_comandas_valores_nonnegative_finite",
        ),
        CheckConstraint(
            "idempotency_key IS NULL OR trim(idempotency_key) <> ''",
            name="ck_comandas_idempotency_nonblank",
        ),
        CheckConstraint(
            "tipo IS NULL OR tipo IN ('Consumo no Local', 'Retirada', 'Entrega', 'Delivery')",
            name="ck_comandas_tipo",
        ),
        CheckConstraint(
            "delivery_status IS NULL OR delivery_status IN "
            "('analise', 'pendente', 'aceito', 'producao', 'pronto', 'transito', 'finalizado', 'recusado')",
            name="ck_comandas_delivery_status",
        ),
        CheckConstraint(
            "status_comanda IS NULL OR status_comanda = 'aguardando_pagamento'",
            name="ck_comandas_status_comanda",
        ),
        CheckConstraint(
            "online_payment_status IS NULL OR online_payment_status IN "
            "('pending', 'pending_released', 'approved', 'rejected', 'cancelled', 'expired', 'error')",
            name="ck_comandas_online_payment_status",
        ),
        Index(
            "ix_comandas_tenant_mesa_fk",
            "restaurante_id",
            "mesa_id",
        ).ddl_if(dialect="postgresql"),
        Index(
            "ix_comandas_tenant_cliente_fk",
            "restaurante_id",
            "cliente_id",
        ).ddl_if(dialect="postgresql"),
        Index(
            "ix_comandas_tenant_open_created",
            "restaurante_id",
            "criado_em",
            "id",
            postgresql_where=text("fechada = false"),
        ).ddl_if(dialect="postgresql"),
        Index(
            "ix_comandas_online_payment_gate",
            "restaurante_id",
            "online_payment_status",
            "criado_em",
        ),
        Index(
            "ix_comandas_tenant_cliente_fechada",
            "restaurante_id",
            "cliente_id",
            "fechada",
        ).ddl_if(dialect="postgresql"),
        Index(
            "ix_comandas_tenant_fechada_fechado_em",
            "restaurante_id",
            "fechada",
            "fechado_em",
            "criado_em",
        ).ddl_if(dialect="postgresql"),
        Index(
            "ix_comandas_garcom_id",
            "garcom_id",
        ).ddl_if(dialect="postgresql"),
    )
    
    id = Column(String, primary_key=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False, index=True)
    mesa_id = Column(Integer, nullable=True, index=True)
    mesa_origem_id = Column(Integer, nullable=True)
    mesa_transferida_de = Column(Integer, nullable=True)
    garcom_id = Column(String, ForeignKey("usuarios.id"), nullable=False)
    cliente_id = Column(String, nullable=True)
    
    tipo = Column(String, default="Consumo no Local")  # Consumo no Local | Retirada
    _identificador = Column("identificador", String, nullable=True)  # Client name encrypted
    numero_pedido = Column(Integer, nullable=False)  # Global sequential order number (shared when splitting)
    idempotency_key = Column(String(128), nullable=True, index=True)
    idempotency_fingerprint = Column(String(64), nullable=True)
    idempotency_fingerprint_version = Column(SmallInteger, nullable=True)

    @hybrid_property
    def identificador(self):
        return decrypt_field(self._identificador)

    @identificador.setter
    def identificador(self, value):
        self._identificador = encrypt_field(value)
    
    fechada = Column(Boolean, default=False, index=True)
    # Marca uma venda real criada intencionalmente para homologar o onboarding.
    # Continua usando modalidade, pagamento, estoque e fechamento canônicos.
    onboarding_test = Column(Boolean, default=False, server_default=text("false"), nullable=False)
    # Consentimento por pedido: nunca implícito pelo telefone informado no checkout.
    whatsapp_status_opt_in = Column(Boolean, default=False, server_default=text("false"), nullable=False)
    criado_em = Column(DateTime, default=lambda: datetime.datetime.now(datetime.timezone.utc))
    fechado_em = Column(DateTime, nullable=True)
    valor_pago = Column(Numeric(14, 2, asdecimal=False), default=0.0, nullable=False)  # Sum of generic partial payments made
    
    # Only customer tracking may disclose the decrypted receipt code.
    delivery_receipt_secret = Column(String, nullable=True)
    delivery_receipt_failed_attempts = Column(Integer, nullable=False, default=0, server_default="0")
    delivery_receipt_retry_at = Column(DateTime, nullable=True)

    # Delivery operational fields
    delivery_status = Column(String, nullable=True)  # analise | pendente | producao | pronto | transito | finalizado
    delivery_taxa = Column(Numeric(14, 2, asdecimal=False), default=0.0)
    _delivery_telefone = Column("delivery_telefone", String, nullable=True)
    _delivery_endereco = Column("delivery_endereco", String, nullable=True)
    motoboy_id = Column(Integer, ForeignKey("motoboys.id"), nullable=True)
    cupom_id = Column(String, ForeignKey("cupons.id"), nullable=True)
    valor_desconto_cupom = Column(Numeric(14, 2, asdecimal=False), default=0.0)
    valor_desconto_cashback = Column(Numeric(14, 2, asdecimal=False), default=0.0)
    delivery_forma_pagamento = Column(String, nullable=True)
    delivery_troco_para = Column(Numeric(14, 2, asdecimal=False), nullable=True)
    delivery_bairro = Column(String, nullable=True)

    # Cashier flow field
    status_comanda = Column(String, nullable=True)  # null (normal) | aguardando_pagamento (table requested bill)
    # Pedidos públicos online só entram nas projeções operacionais após aprovação.
    # NULL preserva todos os fluxos presenciais/legados; pending é uma barreira.
    online_payment_status = Column(String(20), nullable=True)

    @hybrid_property
    def delivery_telefone(self):
        return decrypt_field(self._delivery_telefone)

    @delivery_telefone.setter
    def delivery_telefone(self, value):
        self._delivery_telefone = encrypt_field(value)

    @hybrid_property
    def delivery_endereco(self):
        return decrypt_field(self._delivery_endereco)

    @delivery_endereco.setter
    def delivery_endereco(self, value):
        self._delivery_endereco = encrypt_field(value)

    # Relationships
    criada_por = relationship("Usuario", back_populates="comandas_abertas")
    lancamentos = relationship("Lancamento", back_populates="comanda", cascade="all, delete-orphan")
    itens = relationship("Item", back_populates="comanda", cascade="all, delete-orphan")
    motoboy = relationship("Motoboy", back_populates="comandas")
    cliente = relationship("Cliente", back_populates="comandas")


class Lancamento(Base):
    __tablename__ = "lancamentos"
    __table_args__ = (
        UniqueConstraint(
            "restaurante_id",
            "idempotency_key",
            name="uq_lancamentos_restaurante_idempotency",
        ),
        CheckConstraint(
            "origem IN ('desconhecida', 'garcom', 'caixa', 'smartpos', 'cardapio')",
            name="ck_lancamentos_origem",
        ),
        CheckConstraint(
            "idempotency_key IS NULL OR trim(idempotency_key) <> ''",
            name="ck_lancamentos_idempotency_nonblank",
        ),
        CheckConstraint(
            "status IN ('pendente', 'aceito', 'producao', 'pronto', 'finalizado', 'recusado', 'cancelado')",
            name="ck_lancamentos_status",
        ),
        Index("ix_lancamentos_tenant_timestamp", "restaurante_id", "timestamp").ddl_if(dialect="postgresql"),
        Index("ix_lancamentos_tenant_comanda_status", "restaurante_id", "comanda_id", "status").ddl_if(dialect="postgresql"),
    )

    id = Column(String, primary_key=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False, index=True)
    comanda_id = Column(String, ForeignKey("comandas.id"), nullable=False)
    garcom_id = Column(String, ForeignKey("usuarios.id"), nullable=False)
    idempotency_key = Column(String(128), nullable=True, index=True)
    origem = Column(
        String(24),
        nullable=False,
        default="desconhecida",
        server_default="desconhecida",
    )
    status = Column(
        String(32),
        nullable=False,
        default="pendente",
        server_default="pendente",
        index=True,
    )
    timestamp = Column(DateTime, default=lambda: datetime.datetime.now(datetime.timezone.utc))
    
    # Relationships
    comanda = relationship("Comanda", back_populates="lancamentos")
    garcom = relationship("Usuario", back_populates="lancamentos_feitos")
    itens = relationship("Item", back_populates="lancamento", cascade="all, delete-orphan")


class Item(Base):
    __tablename__ = "itens"
    __table_args__ = (
        ForeignKeyConstraint(
            ['restaurante_id', 'produto_id'],
            ['produtos.restaurante_id', 'produtos.id'],
            name='fk_itens_produto_tenant',
            ondelete='RESTRICT',
        ),
        CheckConstraint(
            "preco_unit >= 0",
            name="ck_itens_preco_unit_nonnegative_finite",
        ),
        CheckConstraint(
            "status IS NULL OR status IN ('preparando', 'pronto', 'entregue', 'cancelado')",
            name="ck_itens_status",
        ),
        Index(
            "ix_itens_tenant_produto_fk",
            "restaurante_id",
            "produto_id",
        ).ddl_if(dialect="postgresql"),
        Index(
            "ix_itens_tenant_comanda_status",
            "restaurante_id",
            "comanda_id",
            "status",
        ).ddl_if(dialect="postgresql"),
    )
    
    id = Column(String, primary_key=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False, index=True)
    comanda_id = Column(String, ForeignKey("comandas.id"), nullable=False, index=True)
    lancamento_id = Column(String, ForeignKey("lancamentos.id"), nullable=False, index=True)
    produto_id = Column(String, nullable=False)
    
    preco_unit = Column(Numeric(14, 2, asdecimal=False), nullable=False)  # Snapshot of price at order time
    observacao = Column(String, default="")
    _cliente_nome = Column("cliente_nome", String, default=lambda: encrypt_field("Consumo Geral"))

    @hybrid_property
    def cliente_nome(self):
        return decrypt_field(self._cliente_nome)

    @cliente_nome.setter
    def cliente_nome(self, value):
        self._cliente_nome = encrypt_field(value)
    
    status = Column(String, default="preparando", index=True)  # preparando | pronto | entregue | cancelado
    cancelado_por = Column(String, ForeignKey("usuarios.id"), nullable=True)
    impresso_em = Column(DateTime, nullable=True)  # Individual unit print log
    pago = Column(Boolean, default=False, nullable=False)  # Settle item payment individually
    
    # Relationships
    comanda = relationship("Comanda", back_populates="itens")
    lancamento = relationship("Lancamento", back_populates="itens")
    produto = relationship("Produto")


class CaixaTurno(Base):
    __tablename__ = "caixa_turnos"
    __table_args__ = (
        CheckConstraint(
            "saldo_inicial >= 0 "
            "AND (declarado_dinheiro IS NULL OR declarado_dinheiro >= 0) "
            "AND (declarado_pix IS NULL OR declarado_pix >= 0) "
            "AND (declarado_cartao IS NULL OR declarado_cartao >= 0)",
            name="ck_caixa_turnos_valores_nonnegative_finite",
        ),
        CheckConstraint(
            "status IS NULL OR status IN ('aberto', 'fechado')",
            name="ck_caixa_turnos_status",
        ),
        Index(
            "uq_caixa_turnos_tenant_open",
            "restaurante_id",
            unique=True,
            postgresql_where=text("status = 'aberto'"),
        ).ddl_if(dialect="postgresql"),
    )
    
    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False, index=True)
    aberto_por_id = Column(String, ForeignKey("usuarios.id"), nullable=False)
    aberto_em = Column(DateTime, default=lambda: datetime.datetime.now(datetime.timezone.utc))
    fechado_em = Column(DateTime, nullable=True)
    fechado_por_id = Column(String, ForeignKey("usuarios.id"), nullable=True)
    
    saldo_inicial = Column(Numeric(14, 2, asdecimal=False), nullable=False)
    declarado_dinheiro = Column(Numeric(14, 2, asdecimal=False), nullable=True)
    declarado_pix = Column(Numeric(14, 2, asdecimal=False), nullable=True)
    declarado_cartao = Column(Numeric(14, 2, asdecimal=False), nullable=True)
    observacao = Column(String, default="")
    status = Column(String, default="aberto", index=True)  # "aberto" | "fechado"

    aberto_por = relationship("Usuario", foreign_keys=[aberto_por_id])
    fechado_por = relationship("Usuario", foreign_keys=[fechado_por_id])


class CaixaMovimentacao(Base):
    __tablename__ = "caixa_movimentacoes"
    __table_args__ = (
        CheckConstraint(
            "valor > 0",
            name="ck_caixa_movimentacoes_valor_positive_finite",
        ),
        CheckConstraint(
            "tipo IN ('suprimento', 'sangria')",
            name="ck_caixa_movimentacoes_tipo",
        ),
        Index(
            "ix_caixa_movimentacoes_usuario_fk",
            "usuario_id",
        ).ddl_if(dialect="postgresql"),
        Index(
            "ix_caixa_movimentacoes_tenant_turno_tipo",
            "restaurante_id",
            "turno_id",
            "tipo",
            postgresql_include=("valor",),
        ).ddl_if(dialect="postgresql"),
        Index(
            "ix_caixa_movimentacoes_tenant_turno_latest",
            "restaurante_id",
            "turno_id",
            text("criado_em DESC"),
            text("id DESC"),
        ).ddl_if(dialect="postgresql"),
    )
    
    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False, index=True)
    turno_id = Column(Integer, ForeignKey("caixa_turnos.id"), nullable=False, index=True)
    usuario_id = Column(String, ForeignKey("usuarios.id"), nullable=True)
    tipo = Column(String, nullable=False)  # "suprimento" | "sangria"
    valor = Column(Numeric(14, 2, asdecimal=False), nullable=False)
    saldo_anterior = Column(Numeric(14, 2, asdecimal=False), default=0.0)
    saldo_posterior = Column(Numeric(14, 2, asdecimal=False), default=0.0)
    descricao = Column(String, default="")
    observacao = Column(String, default="")
    criado_em = Column(DateTime, default=lambda: datetime.datetime.now(datetime.timezone.utc))

    turno = relationship("CaixaTurno")
    usuario = relationship("Usuario", foreign_keys=[usuario_id])


class Pagamento(Base):
    __tablename__ = "pagamentos"
    __table_args__ = (
        UniqueConstraint("restaurante_id", "id", name="uq_pagamentos_restaurante_id_id"),
        CheckConstraint(
            "valor > 0",
            name="ck_pagamentos_valor_positive_finite",
        ),
        CheckConstraint(
            "metodo IN ('dinheiro', 'pix', 'cartao', 'cartao_debito', 'cartao_credito')",
            name="ck_pagamentos_metodo",
        ),
        CheckConstraint(
            "status IS NULL OR status IN ('pendente', 'aprovado', 'cancelado')",
            name="ck_pagamentos_status",
        ),
        CheckConstraint(
            "idempotency_key IS NULL OR trim(idempotency_key) <> ''",
            name="ck_pagamentos_idempotency_nonblank",
        ),
        UniqueConstraint(
            "restaurante_id",
            "idempotency_key",
            name="uq_pagamentos_restaurante_idempotency",
        ),
        ForeignKeyConstraint(
            ["restaurante_id", "cliente_id"],
            ["clientes.restaurante_id", "clientes.id"],
            name="fk_pagamentos_cliente_tenant",
            ondelete="RESTRICT",
        ),
        Index(
            "ix_pagamentos_tenant_cliente_fk",
            "restaurante_id",
            "cliente_id",
        ).ddl_if(dialect="postgresql"),
        Index(
            "ix_pagamentos_tenant_turno_aprovado_metodo",
            "restaurante_id",
            "turno_id",
            "metodo",
            postgresql_where=text("status = 'aprovado'"),
            postgresql_include=("valor", "comanda_id"),
        ).ddl_if(dialect="postgresql"),
        Index(
            "ix_pagamentos_tenant_status_created",
            "restaurante_id",
            "status",
            "criado_em",
        ).ddl_if(dialect="postgresql"),
        Index(
            "ix_pagamentos_turno_id",
            "turno_id",
        ).ddl_if(dialect="postgresql"),
    )
    
    id = Column(String, primary_key=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id", ondelete="CASCADE"), default=lambda: current_restaurante_id.get(), nullable=False, index=True)
    comanda_id = Column(String, ForeignKey("comandas.id"), nullable=False, index=True)
    turno_id = Column(Integer, ForeignKey("caixa_turnos.id"), nullable=False)
    valor = Column(Numeric(14, 2, asdecimal=False), nullable=False)
    metodo = Column(String, nullable=False)  # "dinheiro" | "pix" | "cartao"
    status = Column(String, default="aprovado") # "pendente" | "aprovado" | "cancelado"
    idempotency_key = Column(String(128), nullable=True, index=True)
    item_ids = Column(JSON, nullable=True)
    cliente_id = Column(String, nullable=True)
    cpf_cliente = Column(String, nullable=True, index=True)
    nome_cliente = Column(String, nullable=True)
    nsu_cartao = Column(String, nullable=True)
    chave_nfe_emitida = Column(String, nullable=True)
    criado_em = Column(DateTime, default=lambda: datetime.datetime.now(datetime.timezone.utc))

    # Relationships
    comanda = relationship("Comanda")
    cliente = relationship("Cliente", back_populates="pagamentos")


class RestaurantPaymentAccount(Base):
    """Credenciais de um recebedor conectado a um provedor de pagamentos.

    Tokens nunca são expostos por schemas públicos e permanecem criptografados
    em repouso. O cadastro será preenchido pelo fluxo OAuth do provedor.
    """

    __tablename__ = "restaurant_payment_accounts"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    restaurante_id = Column(
        Integer,
        ForeignKey("restaurantes.id", ondelete="CASCADE"),
        default=lambda: current_restaurante_id.get(),
        nullable=False,
        index=True,
    )
    provider = Column(String(32), nullable=False)
    provider_user_id = Column(String(128), nullable=True)
    provider_environment = Column(String(16), nullable=True)
    status = Column(String(20), nullable=False, default="active")
    _access_token = Column("access_token", Text, nullable=False)
    _refresh_token = Column("refresh_token", Text, nullable=True)
    _webhook_secret = Column("webhook_secret", Text, nullable=False)
    public_key = Column(String(255), nullable=True)
    token_expires_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(
        DateTime(timezone=True),
        default=lambda: datetime.datetime.now(datetime.timezone.utc),
        nullable=False,
    )
    updated_at = Column(
        DateTime(timezone=True),
        default=lambda: datetime.datetime.now(datetime.timezone.utc),
        onupdate=lambda: datetime.datetime.now(datetime.timezone.utc),
        nullable=False,
    )

    __table_args__ = (
        CheckConstraint(
            "provider IN ('mercado_pago', 'pagbank')",
            name="ck_payment_accounts_provider",
        ),
        CheckConstraint(
            "status IN ('active', 'disconnected', 'error')",
            name="ck_payment_accounts_status",
        ),
        UniqueConstraint(
            "restaurante_id",
            "provider",
            name="uq_payment_accounts_tenant_provider",
        ),
        UniqueConstraint(
            "provider",
            "provider_user_id",
            name="uq_payment_accounts_provider_user",
        ),
    )

    @hybrid_property
    def access_token(self):
        return decrypt_field(self._access_token)

    @access_token.setter
    def access_token(self, value):
        self._access_token = encrypt_field(value)

    @hybrid_property
    def refresh_token(self):
        return decrypt_field(self._refresh_token)

    @refresh_token.setter
    def refresh_token(self, value):
        self._refresh_token = encrypt_field(value)

    @hybrid_property
    def webhook_secret(self):
        return decrypt_field(self._webhook_secret)

    @webhook_secret.setter
    def webhook_secret(self, value):
        self._webhook_secret = encrypt_field(value)


class OnlinePaymentIntent(Base):
    """Barreira financeira entre um pedido público e a operação do restaurante."""

    __tablename__ = "online_payment_intents"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    restaurante_id = Column(
        Integer,
        ForeignKey("restaurantes.id", ondelete="CASCADE"),
        default=lambda: current_restaurante_id.get(),
        nullable=False,
        index=True,
    )
    comanda_id = Column(
        String,
        ForeignKey("comandas.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    turno_id = Column(Integer, ForeignKey("caixa_turnos.id"), nullable=False)
    pagamento_id = Column(String, ForeignKey("pagamentos.id"), nullable=True)
    provider = Column(String(32), nullable=False)
    method = Column(String(32), nullable=False)
    status = Column(String(20), nullable=False, default="created")
    amount = Column(Numeric(14, 2, asdecimal=False), nullable=False)
    marketplace_fee = Column(Numeric(14, 2, asdecimal=False), nullable=False, default=0)
    fee_settlement = Column(String(16), nullable=True)
    idempotency_key = Column(String(128), nullable=False)
    external_payment_id = Column(String(128), nullable=True)
    qr_code = Column(Text, nullable=True)
    qr_code_base64 = Column(Text, nullable=True)
    ticket_url = Column(Text, nullable=True)
    expires_at = Column(DateTime(timezone=True), nullable=True)
    reconciliation_attempted_at = Column(DateTime(timezone=True), nullable=True)
    approved_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(
        DateTime(timezone=True),
        default=lambda: datetime.datetime.now(datetime.timezone.utc),
        nullable=False,
    )
    updated_at = Column(
        DateTime(timezone=True),
        default=lambda: datetime.datetime.now(datetime.timezone.utc),
        onupdate=lambda: datetime.datetime.now(datetime.timezone.utc),
        nullable=False,
    )
    last_error = Column(Text, nullable=True)

    __table_args__ = (
        CheckConstraint(
            "provider IN ('mercado_pago', 'direct_pix', 'pagbank')",
            name="ck_online_payment_intents_provider",
        ),
        CheckConstraint(
            "method IN ('pix', 'cartao_credito', 'cartao_debito')",
            name="ck_online_payment_intents_method",
        ),
        CheckConstraint(
            "status IN ('created', 'pending', 'approved', 'rejected', "
            "'cancelled', 'expired', 'error')",
            name="ck_online_payment_intents_status",
        ),
        CheckConstraint("amount > 0", name="ck_online_payment_intents_amount"),
        CheckConstraint(
            "marketplace_fee >= 0 AND marketplace_fee <= amount",
            name="ck_online_payment_intents_marketplace_fee",
        ),
        UniqueConstraint(
            "restaurante_id",
            "comanda_id",
            name="uq_online_payment_intents_tenant_order",
        ),
        UniqueConstraint(
            "restaurante_id",
            "idempotency_key",
            name="uq_online_payment_intents_tenant_idempotency",
        ),
        UniqueConstraint(
            "provider",
            "external_payment_id",
            name="uq_online_payment_intents_provider_payment",
        ),
        Index(
            "ix_online_payment_intents_tenant_status",
            "restaurante_id",
            "status",
            "created_at",
        ),
    )


class OnlinePaymentWebhookEvent(Base):
    """Deduplicação persistente das notificações recebidas do provedor."""

    __tablename__ = "online_payment_webhook_events"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    restaurante_id = Column(
        Integer,
        ForeignKey("restaurantes.id", ondelete="CASCADE"),
        default=lambda: current_restaurante_id.get(),
        nullable=False,
        index=True,
    )
    provider = Column(String(32), nullable=False)
    request_id = Column(String(128), nullable=False)
    external_payment_id = Column(String(128), nullable=False)
    status = Column(String(20), nullable=False, default="received")
    raw_payload = Column(JSON, nullable=True)
    received_at = Column(
        DateTime(timezone=True),
        default=lambda: datetime.datetime.now(datetime.timezone.utc),
        nullable=False,
    )
    processed_at = Column(DateTime(timezone=True), nullable=True)
    last_error = Column(Text, nullable=True)

    __table_args__ = (
        CheckConstraint(
            "provider IN ('mercado_pago', 'pagbank')",
            name="ck_online_payment_webhook_events_provider",
        ),
        CheckConstraint(
            "status IN ('received', 'processed', 'ignored', 'failed')",
            name="ck_online_payment_webhook_events_status",
        ),
        UniqueConstraint(
            "provider",
            "request_id",
            name="uq_online_payment_webhook_events_request",
        ),
        Index(
            "ix_online_payment_webhook_tenant_payment",
            "restaurante_id",
            "external_payment_id",
        ),
    )

# Alias compatibility
Garcom = Usuario


class ConfiguracaoRestaurante(Base):
    __tablename__ = "configuracoes_restaurante"
    __table_args__ = (
        CheckConstraint(
            "taxa_servico_padrao IS NULL OR taxa_servico_padrao BETWEEN 0 AND 100",
            name="ck_config_restaurante_taxa_servico",
        ),
        CheckConstraint(
            "impressao_nome_posicao IN ('cabecalho', 'rodape', 'oculto')",
            name="ck_config_restaurante_impressao_nome_posicao",
        ),
        ForeignKeyConstraint(
            ['restaurante_id', 'cardapio_ativo_id'],
            ['cardapios.restaurante_id', 'cardapios.id'],
            name='fk_config_cardapio_ativo_tenant',
            ondelete='SET NULL',
        ),
    )
    
    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False)
    cardapio_ativo_id = Column(String(36), nullable=True)
    cardapios_adicionais_ids = Column(JSON, nullable=True)
    nicho = Column(String, default="hamburgueria")  # "hamburgueria" | "pizzaria" | "doceria" | "alacarte" | "selfservice"
    mapa_mesas_ativo = Column(Boolean, default=True)
    delivery_ativo = Column(Boolean, default=True)
    # Política operacional canônica. NULL preserva o contrato legado até o
    # restaurante confirmar explicitamente as modalidades que aceita.
    tipos_pedido_ativos = Column(JSON, nullable=True)
    # Restrição exclusiva do cardápio web; NULL preserva modalidades globais.
    tipos_pedido_online_ativos = Column(JSON, nullable=True)
    pedido_minimo = Column(Numeric(14, 2, asdecimal=False), default=0.0)
    pedido_minimo_retirada = Column(Boolean, default=False, nullable=False)
    frete_gratis_valor = Column(Numeric(14, 2, asdecimal=False), default=0.0)
    tipo_taxa_entrega = Column(String, default="fixa")  # "fixa" | "bairro" | "distancia"
    taxa_entrega_fixa = Column(Numeric(14, 2, asdecimal=False), default=7.0, nullable=False)
    tabela_taxas_bairros = Column(JSON, default=list)
    tabela_taxas_km = Column(JSON, default=list)
    # Campanhas por restaurante; componentes referenciam os produtos reais.
    promocoes = Column(JSON, nullable=False, default=list, server_default="[]")
    # NULL = automatic recommendation engine. Ordered SKU IDs = manual cart picks.
    # Public catalog filtering prevents unavailable/foreign/hidden products.
    recomendacoes_sacola_ids = Column(JSON, nullable=True)
    # NULL keeps the automatic popularity ranking.
    destaque_cardapio_produto_id = Column(String, nullable=True)
    taxa_servico_ativa = Column(Boolean, default=True)
    taxa_servico_padrao = Column(Float, default=10.0)
    meta_mensal = Column(Numeric(14, 2, asdecimal=False), default=0.0)
    unificar_vias_delivery = Column(Boolean, default=False)
    impressao_nome_restaurante = Column(String(80), nullable=True)
    impressao_nome_posicao = Column(
        String(20),
        default="cabecalho",
        nullable=False,
    )
    impressao_mensagem_rodape = Column(String(160), nullable=True)
    impressao_mostrar_descricao = Column(Boolean, default=True, nullable=False)
    modo_exclusivo_salao = Column(Boolean, default=True)
    perm_garcom_delivery = Column(Boolean, default=True)
    perm_garcom_editar = Column(Boolean, default=True)
    perm_garcom_taxas = Column(Boolean, default=False)
    perm_garcom_cancelar = Column(Boolean, default=False)
    perm_garcom_status = Column(Boolean, default=True)
    perm_garcom_abrir_vazia = Column(Boolean, default=False)
    perm_garcom_print = Column(Boolean, default=True)
    perm_garcom_fechar = Column(Boolean, default=False)
    perm_garcom_desconto = Column(Boolean, default=False)
    perm_garcom_acrescimo = Column(Boolean, default=False)
    perm_garcom_pessoas = Column(Boolean, default=True)
    perm_garcom_transferir_mesa = Column(Boolean, default=True)
    perm_garcom_transferir_item = Column(Boolean, default=True)
    perm_garcom_chamar = Column(Boolean, default=True)
    perm_garcom_ociosas = Column(Boolean, default=True)
    webhook_url = Column(String(255), nullable=True)
    webhook_secret = Column(String(128), nullable=True)
    webhook_ativo = Column(Boolean, default=False, nullable=False)
    whatsapp_alerts_enabled = Column(Boolean, default=False, nullable=False)
    # Independent tenant authorization to send customer order-status notices.
    whatsapp_customer_notices_enabled = Column(Boolean, nullable=False, default=False, server_default=text("false"))
    # Privileged platform override. Unmanaged tenants retain legacy rollout,
    # while a managed tenant is explicitly authorized (or suspended) per channel.
    whatsapp_platform_managed = Column(Boolean, nullable=False, default=False, server_default=text("false"))
    whatsapp_platform_operator_allowed = Column(Boolean, nullable=False, default=False, server_default=text("false"))
    whatsapp_platform_customer_allowed = Column(Boolean, nullable=False, default=False, server_default=text("false"))
    whatsapp_instance_name = Column(String(100), nullable=True)
    whatsapp_recipient_phone = Column(String(16), nullable=True)
    whatsapp_next_send_at = Column(DateTime(timezone=True), nullable=True)
    # Durable monthly reservation accounting survives outbox retention/cleanup.
    whatsapp_budget_month = Column(String(7), nullable=True)
    whatsapp_budget_attempts = Column(Integer, nullable=False, default=0, server_default="0")
    whatsapp_budget_cost = Column(Numeric(14, 4), nullable=False, default=0, server_default="0")
    whatsapp_consecutive_failures = Column(Integer, default=0, nullable=False)
    whatsapp_circuit_open_until = Column(DateTime(timezone=True), nullable=True)

    restaurante = relationship("Restaurante", lazy="joined")
    cardapio_ativo = relationship("Cardapio", foreign_keys=[restaurante_id, cardapio_ativo_id], overlaps="restaurante")

    @property
    def plano(self):
        return self.restaurante.plano if self.restaurante else "pocket"


class ConfiguracaoIA(Base):
    __tablename__ = "configuracoes_ia"
    __table_args__ = (
        CheckConstraint(
            "desconto_maximo IS NULL OR desconto_maximo BETWEEN 0 AND 100",
            name="ck_config_ia_desconto_maximo",
        ),
    )
    
    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False, index=True)
    permitir_descontos = Column(Boolean, default=False)
    desconto_maximo = Column(Float, default=10.0)
    permitir_upsell = Column(Boolean, default=True)
    tom_de_voz = Column(String, default="direto")  # "direto" | "conversador"
    teto_interacoes = Column(Integer, default=5)


class MensagemWhatsApp(Base):
    __tablename__ = "mensagens_whatsapp"
    
    id = Column(String, primary_key=True, index=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False, index=True)
    _cliente_telefone = Column("cliente_telefone", String, nullable=False)
    remetente = Column(String, nullable=False)  # "cliente" | "ia" | "humano"
    _conteudo = Column("conteudo", String, nullable=False)
    _transcricao = Column("transcricao", String, nullable=True)
    audio_url = Column(String, nullable=True)
    criado_em = Column(DateTime, default=lambda: datetime.datetime.now(datetime.timezone.utc))

    @hybrid_property
    def cliente_telefone(self):
        return decrypt_field(self._cliente_telefone)

    @cliente_telefone.setter
    def cliente_telefone(self, value):
        self._cliente_telefone = encrypt_field(value)

    @hybrid_property
    def conteudo(self):
        return decrypt_field(self._conteudo)

    @conteudo.setter
    def conteudo(self, value):
        self._conteudo = encrypt_field(value)

    @hybrid_property
    def transcricao(self):
        return decrypt_field(self._transcricao)

    @transcricao.setter
    def transcricao(self, value):
        self._transcricao = encrypt_field(value)


class RascunhoPedido(Base):
    __tablename__ = "rascunhos_pedidos"
    
    id = Column(String, primary_key=True, index=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False, index=True)
    _cliente_telefone = Column("cliente_telefone", String, nullable=False)
    _conteudo_json = Column("conteudo_json", String, nullable=False)
    _ia_sugestao_resposta = Column("ia_sugestao_resposta", String, nullable=True)
    status = Column(String, default="pendente")  # "pendente" | "aprovado" | "recusado"
    criado_em = Column(DateTime, default=lambda: datetime.datetime.now(datetime.timezone.utc))

    @hybrid_property
    def cliente_telefone(self):
        return decrypt_field(self._cliente_telefone)

    @cliente_telefone.setter
    def cliente_telefone(self, value):
        self._cliente_telefone = encrypt_field(value)

    @hybrid_property
    def conteudo_json(self):
        return decrypt_field(self._conteudo_json)

    @conteudo_json.setter
    def conteudo_json(self, value):
        self._conteudo_json = encrypt_field(value)

    @hybrid_property
    def ia_sugestao_resposta(self):
        return decrypt_field(self._ia_sugestao_resposta)

    @ia_sugestao_resposta.setter
    def ia_sugestao_resposta(self, value):
        self._ia_sugestao_resposta = encrypt_field(value)


class GrupoModificador(Base):
    __tablename__ = "grupo_modificadores"
    
    id = Column(String, primary_key=True, index=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False, index=True)
    nome = Column(String, nullable=False)
    min_selecoes = Column(Integer, default=0)
    max_selecoes = Column(Integer, default=1)
    grupo_origem_id = Column(String, ForeignKey("grupo_modificadores.id"), nullable=True)
    preco_novo_adicional = Column(Numeric(14, 2, asdecimal=False), nullable=True)
    preco_novo_ovo = Column(Numeric(14, 2, asdecimal=False), nullable=True)
    tipo = Column(String, default="obrigatorio")  # "obrigatorio" | "opcional" | "meio_a_meio"
    regra_preco_meio_a_meio = Column(String(24), nullable=False, default="maior_preco", server_default=text("'maior_preco'"))  # "maior_preco" | "media" | "soma"
    validar_limites_no_pedido = Column(Boolean, nullable=False, default=False, server_default=text("false"))


class ModifierGroupCreationReceipt(Base):
    __tablename__ = "modifier_group_creation_receipts"

    restaurante_id = Column(
        Integer, ForeignKey("restaurantes.id", ondelete="CASCADE"), primary_key=True,
    )
    intention_id = Column(String(36), primary_key=True)
    payload_digest = Column(String(64), nullable=False)
    response = Column(JSON, nullable=False)


class OpcaoModificador(Base):
    __tablename__ = "opcao_modificadores"
    __table_args__ = (UniqueConstraint("restaurante_id", "grupo_id", "opcao_origem_id", name="uq_opcao_grupo_origem"),)
    
    id = Column(String, primary_key=True, index=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False, index=True)
    grupo_id = Column(String, ForeignKey("grupo_modificadores.id"), nullable=False)
    opcao_origem_id = Column(String, ForeignKey("opcao_modificadores.id"), nullable=True)
    nome = Column(String, nullable=False)
    preco_adicional = Column(Numeric(14, 2, asdecimal=False), default=0.0)
    ativo = Column(Boolean, default=True)
    arquivada = Column(Boolean, default=False, server_default=text("false"), nullable=False)


class ProdutoGrupoModificador(Base):
    __tablename__ = "produto_grupo_modificadores"
    __table_args__ = (
        ForeignKeyConstraint(
            ['restaurante_id', 'produto_id'],
            ['produtos.restaurante_id', 'produtos.id'],
            name='fk_produto_grupo_produto_tenant',
            ondelete='CASCADE',
        ),
        Index(
            "ix_produto_grupo_tenant_produto_fk",
            "restaurante_id",
            "produto_id",
        ).ddl_if(dialect="postgresql"),
    )
    
    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False, index=True)
    produto_id = Column(String, nullable=False)
    grupo_id = Column(String, ForeignKey("grupo_modificadores.id"), nullable=False)
    min_selecoes = Column(Integer, nullable=True)
    max_selecoes = Column(Integer, nullable=True)
    modo_selecao = Column(String(16), nullable=True)


class ItemModificador(Base):
    __tablename__ = "item_modificadores"
    __table_args__ = (
        Index("ix_item_modificadores_tenant_item", "restaurante_id", "item_id").ddl_if(dialect="postgresql"),
        Index("ix_item_modificadores_item_id", "item_id").ddl_if(dialect="postgresql"),
        Index("ix_item_modificadores_opcao_modificador_id", "opcao_modificador_id").ddl_if(dialect="postgresql"),
    )
    
    id = Column(Integer, primary_key=True, autoincrement=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False, index=True)
    item_id = Column(String, ForeignKey("itens.id"), nullable=False)
    opcao_modificador_id = Column(String, ForeignKey("opcao_modificadores.id"), nullable=False)
    preco_aplicado = Column(Numeric(14, 2, asdecimal=False), nullable=False)


class ActivityLog(Base):
    __tablename__ = "activity_logs"
    
    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False, index=True)
    garcom_id = Column(String, ForeignKey("usuarios.id"), nullable=False)
    action = Column(String, nullable=False)  # e.g., "CANCEL_ITEM", "APPLY_DISCOUNT", "REOPEN_CAIXA", "GDPR_DELETE"
    details = Column(String, default="")
    timestamp = Column(DateTime, default=lambda: datetime.datetime.now(datetime.timezone.utc))


# Register ORM event listeners to enforce log immutability


@event.listens_for(ActivityLog, 'before_update')
def block_activity_log_update(mapper, connection, target):
    raise PermissionError("Activity logs are immutable and cannot be updated.")

@event.listens_for(ActivityLog, 'before_delete')
def block_activity_log_delete(mapper, connection, target):
    raise PermissionError("Activity logs are immutable and cannot be deleted.")


class SuperAdminAuditLog(Base):
    __tablename__ = "super_admin_audit_logs"
    __table_args__ = (
        Index("ix_super_admin_audit_logs_created_at", "created_at").ddl_if(dialect="postgresql"),
    )

    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    # Sem FK para restaurantes.id (desacoplado na 20261128scale1) para preservar trilha de auditoria após qa_purge.
    restaurante_id = Column(
        Integer,
        default=lambda: current_restaurante_id.get(),
        nullable=False,
        index=True,
    )
    actor = Column(String(255), nullable=False)
    action = Column(String(64), nullable=False)
    reason = Column(Text, nullable=False)
    before_data = Column(JSON, nullable=True)
    after_data = Column(JSON, nullable=True)
    created_at = Column(
        DateTime(timezone=True),
        default=lambda: datetime.datetime.now(datetime.timezone.utc),
        nullable=False,
    )


@event.listens_for(SuperAdminAuditLog, 'before_update')
def block_super_admin_audit_log_update(mapper, connection, target):
    raise PermissionError("Super admin audit logs are immutable and cannot be updated.")


@event.listens_for(SuperAdminAuditLog, 'before_delete')
def block_super_admin_audit_log_delete(mapper, connection, target):
    raise PermissionError("Super admin audit logs are immutable and cannot be deleted.")


class ExternalIssueLink(Base):
    __tablename__ = "external_issue_links"
    __table_args__ = (
        Index("ix_external_issue_links_tenant_created", "restaurante_id", "created_at"),
        Index("ix_external_issue_links_identifier", "external_identifier"),
    )

    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    restaurante_id = Column(
        Integer,
        ForeignKey("restaurantes.id", ondelete="CASCADE"),
        default=lambda: current_restaurante_id.get(),
        nullable=False,
        index=True,
    )
    provider = Column(String(32), default="linear", nullable=False)
    external_issue_id = Column(String(128), nullable=False)
    external_identifier = Column(String(64), nullable=False)
    external_url = Column(String(512), nullable=False)
    title_snapshot = Column(String(255), nullable=False)
    status_snapshot = Column(String(64), nullable=True)
    priority_snapshot = Column(String(32), nullable=True)
    actor = Column(String(255), nullable=False)
    created_at = Column(
        DateTime(timezone=True),
        default=lambda: datetime.datetime.now(datetime.timezone.utc),
        nullable=False,
    )
    updated_at = Column(
        DateTime(timezone=True),
        default=lambda: datetime.datetime.now(datetime.timezone.utc),
        onupdate=lambda: datetime.datetime.now(datetime.timezone.utc),
        nullable=False,
    )


class Insumo(Base):
    __tablename__ = "insumos"
    
    id = Column(String, primary_key=True, index=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False)
    nome = Column(String, nullable=False)
    estoque_atual = Column(Float, default=0.0)
    estoque_minimo = Column(Float, default=10.0)
    estoque_maximo = Column(Float, default=50.0)
    unidade_medida = Column(String, default="un")  # kg, g, l, ml, un
    preco_medio_custo = Column(Numeric(14, 4, asdecimal=False), default=0.0)


class ConfigFidelizacao(Base):
    __tablename__ = "config_fidelizacao"
    
    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    restaurante_id = Column(
        Integer,
        ForeignKey("restaurantes.id"),
        default=lambda: current_restaurante_id.get(),
        nullable=False,
    )
    ativo = Column(Boolean, default=False)
    tipo_recompensa = Column(String, default="PONTOS")  # PONTOS | CASHBACK
    taxa_conversao = Column(Float, default=1.0)  # R$ 1 = X points or X% cashback
    valor_ponto_em_dinheiro = Column(Numeric(14, 4, asdecimal=False), default=0.05)  # 1 point = R$ 0.05 discount


class HistoricoFidelidade(Base):
    __tablename__ = "historico_fidelidade"
    __table_args__ = (
        ForeignKeyConstraint(
            ["restaurante_id", "cliente_id"],
            ["clientes.restaurante_id", "clientes.id"],
            name="fk_historico_fidelidade_cliente_tenant",
            ondelete="RESTRICT",
        ),
        Index(
            "ix_historico_fidelidade_tenant_cliente_fk",
            "restaurante_id",
            "cliente_id",
        ).ddl_if(dialect="postgresql"),
    )
    
    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    restaurante_id = Column(
        Integer,
        ForeignKey("restaurantes.id"),
        default=lambda: current_restaurante_id.get(),
        nullable=False,
    )
    cliente_id = Column(String, nullable=True)
    _cliente_telefone = Column("cliente_telefone", String, nullable=False)
    tipo_movimentacao = Column(String, nullable=False)  # ACUMULO | RESGATE
    valor_delta = Column(Numeric(14, 4, asdecimal=False), nullable=False)
    comanda_id = Column(String, ForeignKey("comandas.id"), nullable=True)
    criado_em = Column(DateTime, default=lambda: datetime.datetime.now(datetime.timezone.utc))

    @hybrid_property
    def cliente_telefone(self):
        return decrypt_field(self._cliente_telefone)

    @cliente_telefone.setter
    def cliente_telefone(self, value):
        self._cliente_telefone = encrypt_field(value)

    cliente = relationship("Cliente", back_populates="historico_fidelidade")


class Cliente(Base):
    __tablename__ = "clientes"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False)
    _telefone = Column("telefone", Text, nullable=False)
    telefone_hash = Column(String(64), nullable=False)
    _nome = Column("nome", Text, nullable=False)
    _endereco = Column("endereco", Text, nullable=True)
    _email = Column("email", Text, nullable=True)
    email_hash = Column(String(64), nullable=True)
    senha_hash = Column(String, nullable=True)
    password_reset_at = Column(DateTime(timezone=True), nullable=True)
    email_verificado_em = Column(DateTime(timezone=True), nullable=True)
    telefone_verificado_em = Column(DateTime(timezone=True), nullable=True)
    saldo_pontos = Column(Integer, default=0, nullable=False)
    saldo_cashback = Column(Numeric(14, 2, asdecimal=False), default=0.0, nullable=False)
    criado_em = Column(DateTime, default=lambda: datetime.datetime.now(datetime.timezone.utc))

    __table_args__ = (
        UniqueConstraint(
            "restaurante_id",
            "id",
            name="uq_clientes_restaurante_id_id",
        ),
        UniqueConstraint(
            "restaurante_id",
            "telefone_hash",
            name="uq_restaurante_cliente_telefone",
        ),
        UniqueConstraint(
            "restaurante_id",
            "email_hash",
            name="uq_restaurante_cliente_email",
        ),
        CheckConstraint(
            "saldo_cashback >= 0",
            name="ck_clientes_cashback_nonnegative_finite",
        ),
    )

    @hybrid_property
    def telefone(self):
        return decrypt_field(self._telefone)

    @telefone.setter
    def telefone(self, value):
        if value is None:
            self._telefone = None
            return
        raw = str(value).strip()
        digits = "".join(char for char in raw if char.isdigit())
        normalized = digits if len(digits) in {10, 11} else raw
        self._telefone = encrypt_field(normalized)

    @hybrid_property
    def nome(self):
        return decrypt_field(self._nome)

    @nome.setter
    def nome(self, value):
        normalized = " ".join(str(value or "").strip().split())
        self._nome = encrypt_field(normalized)

    @hybrid_property
    def endereco(self):
        return decrypt_field(self._endereco)

    @endereco.setter
    def endereco(self, value):
        normalized = str(value or "").strip() or None
        self._endereco = encrypt_field(normalized)

    @hybrid_property
    def email(self):
        return decrypt_field(self._email)

    @email.setter
    def email(self, value):
        normalized = str(value or "").strip().lower() or None
        self._email = encrypt_field(normalized)

    comandas = relationship("Comanda", back_populates="cliente")
    pagamentos = relationship("Pagamento", back_populates="cliente")
    historico_fidelidade = relationship(
        "HistoricoFidelidade",
        back_populates="cliente",
    )
    avaliacoes = relationship(
        "AvaliacaoCliente",
        back_populates="cliente",
        cascade="all, delete-orphan",
    )


@event.listens_for(Cliente, "before_insert")
@event.listens_for(Cliente, "before_update")
def _sync_cliente_pii_blind_indexes(_mapper, _connection, target: Cliente) -> None:
    restaurante_id = int(target.restaurante_id or current_restaurante_id.get() or 0)
    telefone = str(target.telefone or "").strip()
    if telefone:
        target.telefone_hash = pii_lookup_hash(
            "cliente-telefone",
            restaurante_id,
            telefone,
        )
    email = str(target.email or "").strip().lower()
    target.email_hash = (
        pii_lookup_hash("cliente-email", restaurante_id, email)
        if email
        else None
    )


class AvaliacaoCliente(Base):
    __tablename__ = "avaliacoes_clientes"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    restaurante_id = Column(
        Integer,
        ForeignKey("restaurantes.id", ondelete="CASCADE"),
        default=lambda: current_restaurante_id.get(),
        nullable=False,
        index=True,
    )
    cliente_id = Column(String, nullable=False, index=True)
    comanda_id = Column(String, ForeignKey("comandas.id", ondelete="SET NULL"), nullable=True, index=True)
    nota = Column(Integer, nullable=False)
    comentario = Column(String(1000), nullable=True)
    criado_em = Column(DateTime(timezone=True), default=lambda: datetime.datetime.now(datetime.timezone.utc), nullable=False)

    __table_args__ = (
        ForeignKeyConstraint(
            ['restaurante_id', 'cliente_id'],
            ['clientes.restaurante_id', 'clientes.id'],
            name='fk_avaliacoes_clientes_cliente_tenant',
            ondelete='CASCADE',
        ),
        CheckConstraint(
            "nota >= 1 AND nota <= 5",
            name="ck_avaliacoes_clientes_nota_range",
        ),
        UniqueConstraint('restaurante_id', 'comanda_id', name='uq_avaliacoes_clientes_tenant_comanda'),
        Index(
            "ix_avaliacoes_clientes_tenant_criado",
            "restaurante_id",
            "criado_em",
        ),
    )

    cliente = relationship("Cliente", back_populates="avaliacoes")
    comanda = relationship("Comanda")



class Motoboy(Base):
    __tablename__ = "motoboys"
    __table_args__ = (
        UniqueConstraint(
            "restaurante_id",
            "usuario_id",
            name="uq_motoboys_restaurante_usuario",
        ),
    )
    
    id = Column(Integer, primary_key=True, index=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False, index=True)
    usuario_id = Column(String, ForeignKey("usuarios.id", ondelete="SET NULL"), nullable=True, index=True)
    nome = Column(String, nullable=False)
    telefone = Column(String, nullable=False)
    ativo = Column(Boolean, default=True)
    
    # Relationship to comandas and usuario
    comandas = relationship("Comanda", back_populates="motoboy")
    usuario = relationship("Usuario", back_populates="motoboy_perfil")


class DeliveryCourierReassignmentAudit(Base):
    """Append-only evidence for exceptional courier changes after dispatch."""

    __tablename__ = "delivery_courier_reassignment_audit"
    __table_args__ = (
        CheckConstraint(
            "length(trim(reason)) >= 3",
            name="ck_delivery_courier_reassignment_reason",
        ),
        Index(
            "ix_delivery_courier_reassignment_tenant_order_created",
            "restaurante_id",
            "comanda_id",
            "created_at",
        ),
    )

    id = Column(Integer, primary_key=True, autoincrement=True)
    restaurante_id = Column(
        Integer,
        ForeignKey("restaurantes.id", ondelete="CASCADE"),
        default=lambda: current_restaurante_id.get(),
        nullable=False,
        index=True,
    )
    comanda_id = Column(
        String,
        ForeignKey("comandas.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    previous_motoboy_id = Column(
        Integer,
        ForeignKey("motoboys.id", ondelete="SET NULL"),
        nullable=True,
    )
    new_motoboy_id = Column(
        Integer,
        ForeignKey("motoboys.id", ondelete="SET NULL"),
        nullable=True,
    )
    previous_motoboy_name = Column(String, nullable=False)
    new_motoboy_name = Column(String, nullable=False)
    actor_user_id = Column(
        String,
        ForeignKey("usuarios.id", ondelete="SET NULL"),
        nullable=True,
    )
    actor_name = Column(String, nullable=False)
    reason = Column(Text, nullable=False)
    created_at = Column(
        DateTime(timezone=True),
        default=lambda: datetime.datetime.now(datetime.timezone.utc),
        nullable=False,
    )


class MotoboyTokenAtivo(Base):
    __tablename__ = "motoboy_tokens_ativos"
    
    jti = Column(String(64), primary_key=True, index=True)
    motoboy_id = Column(Integer, ForeignKey("motoboys.id"), nullable=False, index=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False, index=True)
    criado_em = Column(DateTime(timezone=True), default=lambda: datetime.datetime.now(datetime.timezone.utc))
    revogado = Column(Boolean, default=False, nullable=False)

    motoboy = relationship("Motoboy")


class Distribuidor(Base):
    __tablename__ = "distribuidores"
    
    id = Column(String, primary_key=True, index=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False)
    nome_fantasia = Column(String, nullable=False)
    razao_social = Column(String, nullable=True)
    cnpj = Column(String, nullable=True)
    lead_time_dias = Column(Integer, default=3)


class NotaEntrada(Base):
    __tablename__ = "notas_entrada"
    
    id = Column(String, primary_key=True, index=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False)
    chave_acesso = Column(String, nullable=True)
    numero_nota = Column(String, nullable=False)
    data_emissao = Column(String, nullable=True)
    distribuidor_id = Column(String, ForeignKey("distribuidores.id"), nullable=False)
    valor_total = Column(Numeric(14, 2, asdecimal=False), default=0.0)
    
    # Relationships
    distribuidor = relationship("Distribuidor")
    itens = relationship("ItemNotaEntrada", back_populates="nota", cascade="all, delete-orphan")


class ItemNotaEntrada(Base):
    __tablename__ = "itens_nota_entrada"
    
    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False)
    nota_id = Column(String, ForeignKey("notas_entrada.id"), nullable=False)
    insumo_id = Column(String, ForeignKey("insumos.id"), nullable=False)
    quantidade = Column(Float, nullable=False)
    preco_unitario = Column(Numeric(14, 4, asdecimal=False), nullable=False)
    
    # Relationships
    nota = relationship("NotaEntrada", back_populates="itens")
    insumo = relationship("Insumo")


class EntradaEstoque(Base):
    __tablename__ = "entradas_estoque"
    __table_args__ = (
        Index(
            "ix_entradas_estoque_distribuidor_fk",
            "distribuidor_id",
        ).ddl_if(dialect="postgresql"),
        Index(
            "ix_entradas_estoque_usuario_fk",
            "usuario_id",
        ).ddl_if(dialect="postgresql"),
    )
    
    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()), index=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False, index=True)
    distribuidor_id = Column(String, ForeignKey("distribuidores.id"), nullable=True)
    numero_documento = Column(String, nullable=True)
    data_emissao = Column(String, nullable=True)
    observacao = Column(String, default="")
    valor_total = Column(Numeric(14, 2, asdecimal=False), default=0.0)
    tipo_entrada = Column(String, default="MANUAL")  # MANUAL | XML
    usuario_id = Column(String, ForeignKey("usuarios.id"), nullable=True)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.datetime.now(datetime.timezone.utc))

    # Relationships
    distribuidor = relationship("Distribuidor")
    usuario = relationship("Usuario")
    itens = relationship("ItemEntradaEstoque", back_populates="entrada", cascade="all, delete-orphan")


class ItemEntradaEstoque(Base):
    __tablename__ = "itens_entrada_estoque"
    __table_args__ = (
        Index(
            "ix_itens_entrada_entrada_fk",
            "entrada_id",
        ).ddl_if(dialect="postgresql"),
        Index(
            "ix_itens_entrada_insumo_fk",
            "insumo_id",
        ).ddl_if(dialect="postgresql"),
    )
    
    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False, index=True)
    entrada_id = Column(String, ForeignKey("entradas_estoque.id"), nullable=False)
    insumo_id = Column(String, ForeignKey("insumos.id"), nullable=False)
    quantidade = Column(Float, nullable=False)
    unidade_medida = Column(String, default="un")
    custo_unitario = Column(Numeric(14, 4, asdecimal=False), nullable=False)
    subtotal = Column(Numeric(14, 2, asdecimal=False), nullable=False)

    # Relationships
    entrada = relationship("EntradaEstoque", back_populates="itens")
    insumo = relationship("Insumo")


class MovimentacaoEstoque(Base):
    __tablename__ = "movimentacoes_estoque"
    __table_args__ = (
        Index(
            "ix_movimentacoes_estoque_usuario_fk",
            "usuario_id",
        ).ddl_if(dialect="postgresql"),
    )
    
    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False, index=True)
    insumo_id = Column(String, ForeignKey("insumos.id"), nullable=False, index=True)
    tipo = Column(String, nullable=False, index=True)  # entrada | saida | perda | ajuste_positivo | ajuste_negativo | contagem
    quantidade = Column(Float, nullable=False)
    saldo_anterior = Column(Float, nullable=False)
    saldo_posterior = Column(Float, nullable=False)
    custo_unitario = Column(Numeric(14, 4, asdecimal=False), default=0.0)
    motivo = Column(String, nullable=False)
    observacao = Column(String, default="")
    origem = Column(String, default="movimentacao_manual")  # entrada_manual | xml | movimentacao_manual | contagem
    referencia_id = Column(String, nullable=True)
    usuario_id = Column(String, ForeignKey("usuarios.id"), nullable=True)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.datetime.now(datetime.timezone.utc))

    # Relationships
    insumo = relationship("Insumo")
    usuario = relationship("Usuario")


class SessaoContagemEstoque(Base):
    __tablename__ = "sessoes_contagem_estoque"
    __table_args__ = (
        Index(
            "ix_sessoes_contagem_usuario_fk",
            "usuario_id",
        ).ddl_if(dialect="postgresql"),
    )
    
    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()), index=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False, index=True)
    status = Column(String, default="rascunho", nullable=False, index=True)  # rascunho | confirmada
    observacao = Column(String, default="")
    usuario_id = Column(String, ForeignKey("usuarios.id"), nullable=True)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.datetime.now(datetime.timezone.utc))
    confirmada_em = Column(DateTime(timezone=True), nullable=True)

    # Relationships
    usuario = relationship("Usuario")
    itens = relationship("ItemContagemEstoque", back_populates="contagem", cascade="all, delete-orphan")


class ItemContagemEstoque(Base):
    __tablename__ = "itens_contagem_estoque"
    __table_args__ = (
        Index(
            "ix_itens_contagem_contagem_fk",
            "contagem_id",
        ).ddl_if(dialect="postgresql"),
        Index(
            "ix_itens_contagem_insumo_fk",
            "insumo_id",
        ).ddl_if(dialect="postgresql"),
    )
    
    id = Column(Integer, primary_key=True, index=True, autoincrement=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), default=lambda: current_restaurante_id.get(), nullable=False, index=True)
    contagem_id = Column(String, ForeignKey("sessoes_contagem_estoque.id"), nullable=False)
    insumo_id = Column(String, ForeignKey("insumos.id"), nullable=False)
    quantidade_sistema = Column(Float, nullable=False)
    quantidade_contada = Column(Float, nullable=False)
    diferenca = Column(Float, nullable=False)
    ajustado = Column(Boolean, default=False)

    # Relationships
    contagem = relationship("SessaoContagemEstoque", back_populates="itens")
    insumo = relationship("Insumo")


class CustomerRegistrationChallenge(Base):
    __tablename__ = "customer_registration_challenges"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    restaurante_id = Column(
        Integer,
        ForeignKey("restaurantes.id", ondelete="CASCADE"),
        default=lambda: current_restaurante_id.get(),
        nullable=False,
        index=True,
    )
    _nome = Column("nome", Text, nullable=False)
    _email = Column("email", Text, nullable=False)
    email_hash = Column(String(64), nullable=False)
    _telefone = Column("telefone", Text, nullable=False)
    _endereco = Column("endereco", Text, nullable=True)
    senha_hash = Column(String, nullable=False)
    token_hash = Column(String(64), nullable=False)
    expira_em = Column(DateTime(timezone=True), nullable=False)
    criado_em = Column(
        DateTime(timezone=True),
        default=lambda: datetime.datetime.now(datetime.timezone.utc),
        nullable=False,
    )
    ultimo_envio_em = Column(DateTime(timezone=True), nullable=False)
    email_verificado_em = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        UniqueConstraint(
            "restaurante_id",
            "email_hash",
            name="uq_customer_registration_challenges_tenant_email",
        ),
        UniqueConstraint(
            "restaurante_id",
            "token_hash",
            name="uq_customer_registration_challenges_tenant_token",
        ),
    )

    @hybrid_property
    def nome(self):
        return decrypt_field(self._nome)

    @nome.setter
    def nome(self, value):
        self._nome = encrypt_field(" ".join(str(value or "").strip().split()))

    @hybrid_property
    def email(self):
        return decrypt_field(self._email)

    @email.setter
    def email(self, value):
        self._email = encrypt_field(str(value or "").strip().lower())

    @hybrid_property
    def telefone(self):
        return decrypt_field(self._telefone)

    @telefone.setter
    def telefone(self, value):
        raw = str(value or "").strip()
        digits = "".join(char for char in raw if char.isdigit())
        normalized = digits if len(digits) in {10, 11} else raw
        self._telefone = encrypt_field(normalized)

    @hybrid_property
    def endereco(self):
        return decrypt_field(self._endereco)

    @endereco.setter
    def endereco(self, value):
        self._endereco = encrypt_field(str(value or "").strip() or None)


@event.listens_for(CustomerRegistrationChallenge, "before_insert")
@event.listens_for(CustomerRegistrationChallenge, "before_update")
def _sync_registration_challenge_pii_blind_index(
    _mapper,
    _connection,
    target: CustomerRegistrationChallenge,
) -> None:
    restaurante_id = int(target.restaurante_id or current_restaurante_id.get() or 0)
    target.email_hash = pii_lookup_hash(
        "cliente-email",
        restaurante_id,
        str(target.email or "").strip().lower(),
    )


class OtpChallenge(Base):
    __tablename__ = "otp_challenges"

    id = Column(Integer, primary_key=True, autoincrement=True)
    restaurante_id = Column(
        Integer,
        ForeignKey("restaurantes.id", ondelete="CASCADE"),
        default=lambda: current_restaurante_id.get(),
        nullable=False,
        index=True,
    )
    telefone_hash = Column(String(64), nullable=False)
    otp_hash = Column(String(64), nullable=False)
    expira_em = Column(DateTime(timezone=True), nullable=False)
    tentativas = Column(Integer, nullable=False, default=0)
    ultimo_envio_em = Column(DateTime(timezone=True), nullable=False)
    janela_iniciada_em = Column(DateTime(timezone=True), nullable=False)
    envios_na_janela = Column(Integer, nullable=False, default=1)

    __table_args__ = (
        UniqueConstraint(
            "restaurante_id",
            "telefone_hash",
            name="uq_otp_challenges_restaurante_telefone",
        ),
    )


class PublicRateLimit(Base):
    __tablename__ = "public_rate_limits"

    id = Column(Integer, primary_key=True, autoincrement=True)
    restaurante_id = Column(
        Integer,
        ForeignKey("restaurantes.id", ondelete="CASCADE"),
        default=lambda: current_restaurante_id.get(),
        nullable=False,
        index=True,
    )
    scope = Column(String(50), nullable=False)
    key_hash = Column(String(64), nullable=False)
    janela_iniciada_em = Column(DateTime(timezone=True), nullable=False)
    requisicoes = Column(Integer, nullable=False, default=0)

    __table_args__ = (
        UniqueConstraint(
            "restaurante_id",
            "scope",
            "key_hash",
            name="uq_public_rate_limits_tenant_scope_key",
        ),
    )


class PrintJob(Base):
    __tablename__ = "print_jobs"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id", ondelete="CASCADE"), default=lambda: current_restaurante_id.get(), nullable=False, index=True)
    document_type = Column(String, nullable=False)  # "producao" | "fechamento" | "entrega"
    destination = Column(String, nullable=False, default="COZINHA")  # "COZINHA" | "BAR" | "FECHAMENTO" | "ENTREGA"
    source_type = Column(String, nullable=False)  # "pedido" | "comanda" | "delivery"
    source_id = Column(String, nullable=False)
    payload_text = Column(String, nullable=False)
    status = Column(String, nullable=False, default="pending", index=True)  # "pending" | "claimed" | "printing" | "printed" | "failed" | "cancelled"
    attempts = Column(Integer, nullable=False, default=0)
    idempotency_key = Column(String, nullable=False, index=True)
    agent_id = Column(String, nullable=True)
    printer_name = Column(String, nullable=True)
    printer_route_agent_id = Column(String(200), nullable=True)
    printer_endpoint_id = Column(String(120), nullable=True)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.datetime.now(datetime.timezone.utc))
    claimed_at = Column(DateTime(timezone=True), nullable=True)
    printed_at = Column(DateTime(timezone=True), nullable=True)
    last_error = Column(String, nullable=True)

    __table_args__ = (
        UniqueConstraint("restaurante_id", "idempotency_key", name="uq_print_jobs_restaurante_idempotency"),
        Index(
            "ix_print_jobs_tenant_pending_fifo",
            "restaurante_id",
            "created_at",
            "id",
            postgresql_where=text("status = 'pending'"),
        ),
        Index(
            "ix_print_jobs_tenant_status_created",
            "restaurante_id",
            "status",
            "created_at",
        ),
        Index(
            "ix_print_jobs_tenant_active_queue",
            "restaurante_id",
            "status",
            "claimed_at",
            "created_at",
            postgresql_where=text("status IN ('pending', 'claimed')"),
        ).ddl_if(dialect="postgresql"),
    )


class PrintAgentToken(Base):
    __tablename__ = "print_agent_tokens"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id", ondelete="CASCADE"), default=lambda: current_restaurante_id.get(), nullable=False, index=True)
    agent_id = Column(String, nullable=False)  # ex: "caixa-principal"
    token_hash = Column(String, nullable=False)  # SHA-256 hash (nunca token puro!)
    ativo = Column(Boolean, default=True, nullable=False)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.datetime.now(datetime.timezone.utc))
    last_seen_at = Column(DateTime(timezone=True), nullable=True)
    printer_diagnostics = Column(JSON, nullable=True)
    diagnostics_updated_at = Column(DateTime(timezone=True), nullable=True)
    pending_command = Column(JSON, nullable=True)
    command_requested_at = Column(DateTime(timezone=True), nullable=True)
    last_command_result = Column(JSON, nullable=True)
    command_completed_at = Column(DateTime(timezone=True), nullable=True)
    is_primary = Column(Boolean, default=False, nullable=False, server_default=text("false"))

    __table_args__ = (
        UniqueConstraint("restaurante_id", "agent_id", name="uq_print_agent_tokens_restaurante_agent"),
    )


class NotificacaoWhatsApp(Base):
    __tablename__ = "notificacoes_whatsapp"
    __table_args__ = (
        Index(
            "ix_notificacoes_whatsapp_wamid_tenant",
            "wamid",
            "restaurante_id",
            postgresql_where=text("restaurante_id IS NOT NULL"),
        ).ddl_if(dialect="postgresql"),
    )

    id = Column(Integer, primary_key=True, autoincrement=True, index=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id", ondelete="CASCADE"), default=lambda: current_restaurante_id.get(), nullable=True, index=True)
    comanda_id = Column(String(100), nullable=True, index=True)

    telefone = Column(String(20), nullable=True)
    tipo = Column(String(50), default="status_pedido", nullable=True)  # "otp", "status_pedido", "marketing"
    status_envio = Column(String(20), default="pendente", nullable=True)  # "pendente", "enviado", "entregue", "falhou"
    wamid = Column(String(255), nullable=True, index=True)
    recipient_id = Column(String(50), nullable=True)
    status = Column(String(50), nullable=True)
    error_code = Column(Integer, nullable=True)
    error_title = Column(Text, nullable=True)
    error_message = Column(Text, nullable=True)
    conteudo = Column(Text, nullable=True)
    raw_payload = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.datetime.now(datetime.timezone.utc))
    updated_at = Column(DateTime(timezone=True), default=lambda: datetime.datetime.now(datetime.timezone.utc), onupdate=lambda: datetime.datetime.now(datetime.timezone.utc))


class WhatsAppUsageMetric(Base):
    """Durable, tenant-scoped UTC monthly aggregates; no contact or content."""
    __tablename__ = "whatsapp_usage_metrics"
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id", ondelete="CASCADE"), primary_key=True,
                            default=lambda: current_restaurante_id.get())
    month_utc = Column(String(7), primary_key=True)
    attempts = Column(Integer, nullable=False, server_default="0", default=0)
    accepted = Column(Integer, nullable=False, server_default="0", default=0)
    failed = Column(Integer, nullable=False, server_default="0", default=0)
    discarded = Column(Integer, nullable=False, server_default="0", default=0)
    deferred = Column(Integer, nullable=False, server_default="0", default=0)
    queue_latency_total_ms = Column(BigInteger, nullable=False, server_default="0", default=0)
    queue_latency_samples = Column(Integer, nullable=False, server_default="0", default=0)
    estimated_customer_cost_brl = Column(Numeric(14, 4), nullable=False, server_default="0", default=0)


class CentralWhatsAppSenderState(Base):
    # Global technical state: intentionally shared by all released tenants.
    # Contains neither phone numbers nor credentials or message content.
    __tablename__ = "central_whatsapp_sender_state"
    sender_key = Column(String(64), primary_key=True)
    suspended_at = Column(DateTime(timezone=True), nullable=True)
    accept_events_after = Column(DateTime(timezone=True), nullable=True)
    campaign_day = Column(String(10), nullable=True)
    campaign_attempts = Column(Integer, nullable=False, default=0, server_default="0")
    next_send_at = Column(DateTime(timezone=True), nullable=True)
    circuit_open_until = Column(DateTime(timezone=True), nullable=True)
    failures = Column(Integer, nullable=False, default=0, server_default="0")


class WhatsAppContactOptOut(Base):
    __tablename__ = "whatsapp_contact_opt_outs"
    marketing_only = Column(Boolean, nullable=False, default=False, server_default=text("false"))
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id", ondelete="CASCADE"), primary_key=True, default=lambda: current_restaurante_id.get())
    phone_hash = Column(String(64), primary_key=True)
    created_at = Column(DateTime(timezone=True), nullable=False, default=lambda: datetime.datetime.now(datetime.timezone.utc))


class WhatsAppOptOutCapability(Base):
    marketing_only = Column(Boolean, nullable=False, default=False, server_default=text("false"))
    # Only a SHA-256 digest of the random capability is retained.
    __tablename__ = "whatsapp_opt_out_capabilities"
    __table_args__ = (Index("ix_wa_optout_capability_tenant", "restaurante_id"),)
    token_hash = Column(String(64), primary_key=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id", ondelete="CASCADE"), nullable=False, default=lambda: current_restaurante_id.get())
    phone_hash = Column(String(64), nullable=False)
    expires_at = Column(DateTime(timezone=True), nullable=False)


class IntegrationOutbox(Base):
    """Tabela de Transactional Outbox para mensageria e integrações assíncronas do KÔMA."""
    __tablename__ = "integration_outbox"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id", ondelete="CASCADE"), default=lambda: current_restaurante_id.get(), nullable=False, index=True)
    event_id = Column(String(64), nullable=False, index=True)
    event_name = Column(String(64), nullable=False)  # ex: "koma.order.created", "koma.order.ready"
    aggregate_type = Column(String(32), nullable=False, default="order")
    aggregate_id = Column(String(64), nullable=False)
    payload = Column(JSON, nullable=False)
    status = Column(String(20), nullable=False, default="pending", index=True)  # "pending", "processing", "delivered", "failed", "dead_letter"
    attempts = Column(Integer, nullable=False, default=0)
    max_attempts = Column(Integer, nullable=False, default=5)
    next_retry_at = Column(DateTime(timezone=True), nullable=True)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.datetime.now(datetime.timezone.utc), nullable=False)
    processed_at = Column(DateTime(timezone=True), nullable=True)
    locked_at = Column(DateTime(timezone=True), nullable=True)
    locked_by = Column(String(64), nullable=True)
    last_error = Column(Text, nullable=True)
    response_status_code = Column(Integer, nullable=True)

    __table_args__ = (
        UniqueConstraint("restaurante_id", "event_id", name="uq_integration_outbox_tenant_event"),
        Index("ix_integration_outbox_dispatch_queue", "restaurante_id", "status", "next_retry_at", "created_at"),
        Index("ix_integration_outbox_processing_stale", "status", "locked_at"),
    )


class MarketplaceMerchantBinding(Base):
    """Vínculo autorizado entre um merchant externo e um restaurante KÔMA."""

    __tablename__ = "marketplace_merchant_bindings"

    id = Column(String(64), primary_key=True, default=lambda: str(uuid.uuid4()))
    restaurante_id = Column(
        Integer,
        ForeignKey("restaurantes.id", ondelete="CASCADE"),
        default=lambda: current_restaurante_id.get(),
        nullable=False,
    )
    provider = Column(String(32), nullable=False)
    merchant_id = Column(String(128), nullable=False)
    active = Column(Boolean, nullable=False, default=True)
    auto_accept = Column(Boolean, nullable=False, default=False)
    environment = Column(String(16), nullable=False, default="test", server_default="test")
    merchant_name = Column(String(160), nullable=True)
    authorization_status = Column(String(32), nullable=False, default="pending", server_default="pending")
    authorized_modules = Column(JSON, nullable=True)
    last_event_at = Column(DateTime(timezone=True), nullable=True)
    last_sync_error = Column(Text, nullable=True)
    catalog_write_generation = Column(BigInteger, nullable=False, default=0, server_default="0")
    catalog_write_receipt = Column(JSON, nullable=True)
    merchant_hours_receipt = Column(JSON, nullable=True)
    merchant_pause_receipt = Column(JSON, nullable=True)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.datetime.now(datetime.timezone.utc), nullable=False)
    updated_at = Column(DateTime(timezone=True), default=lambda: datetime.datetime.now(datetime.timezone.utc), nullable=False)

    __table_args__ = (
        CheckConstraint("catalog_write_generation >= 0", name="ck_marketplace_catalog_generation"),
        Index("ix_marketplace_bindings_tenant_provider", "restaurante_id", "provider", "active"),
        Index(
            "uq_marketplace_bindings_active_merchant",
            "provider",
            "merchant_id",
            unique=True,
            sqlite_where=text("active = 1"),
            postgresql_where=text("active IS TRUE"),
        ),
    )



class IfoodOnboardingRequest(Base):
    """Solicitação de onboarding iFood (pré-tenant ou restaurante existente).

    Pré-cadastro não reserva CNPJ nem merchant: várias solicitações pendentes
    podem coexistir com o mesmo CNPJ/merchant (unidades diferentes da mesma
    rede, por exemplo). A exclusividade só nasce no binding ATIVO
    (``uq_marketplace_bindings_active_merchant``). CNPJ é o documento da loja
    (só dígitos, sem formatação) e não se confunde com ``merchant_id`` (UUID
    da loja no iFood). Nunca guardar senha do iFood aqui; o token de
    retomada pré-tenant é guardado apenas como hash SHA-256 e a senha do
    admin KÔMA (definida pelo dono) apenas como hash bcrypt em
    ``admin_password_hash``, limpo após o provisionamento.
    """

    __tablename__ = "ifood_onboarding_requests"

    id = Column(String(64), primary_key=True, default=lambda: str(uuid.uuid4()))
    # NULL no pré-cadastro (source="new") até o provisionamento; preenchido no
    # caminho de restaurante existente e após provisionar/vincular.
    restaurante_id = Column(
        Integer,
        ForeignKey("restaurantes.id", ondelete="SET NULL"),
        nullable=True,
    )
    resume_token_hash = Column(String(64), nullable=True)
    # Hash bcrypt da senha do admin KÔMA definida no pré-cadastro.
    # Nunca texto puro, nunca exposto na API; limpo após
    # provisionar (ou em status terminal).
    admin_password_hash = Column(String(255), nullable=True)
    source = Column(String(16), nullable=False, default="new", server_default="new")
    contact_name = Column(String(160), nullable=False)
    contact_email = Column(String(160), nullable=False)
    contact_phone = Column(String(32), nullable=False)
    restaurant_name = Column(String(200), nullable=False)
    cnpj = Column(String(14), nullable=False)
    merchant_id = Column(String(128), nullable=True)
    merchant_name = Column(String(160), nullable=True)
    status = Column(String(32), nullable=False, default="received", server_default="received")
    # Trilha de evidências do operador: lista JSON de
    # {action, actor, evidence, at, from_status, to_status}.
    evidence = Column(JSON, nullable=True)
    operator_actor = Column(String(160), nullable=True)
    requested_at = Column(DateTime(timezone=True), nullable=True)
    verified_at = Column(DateTime(timezone=True), nullable=True)
    expires_at = Column(DateTime(timezone=True), nullable=True)
    provisioned_restaurante_id = Column(
        Integer,
        ForeignKey("restaurantes.id", ondelete="SET NULL"),
        nullable=True,
    )
    binding_id = Column(
        String(64),
        ForeignKey("marketplace_merchant_bindings.id", ondelete="SET NULL"),
        nullable=True,
    )
    created_at = Column(
        DateTime(timezone=True),
        default=lambda: datetime.datetime.now(datetime.timezone.utc),
        nullable=False,
    )
    updated_at = Column(
        DateTime(timezone=True),
        default=lambda: datetime.datetime.now(datetime.timezone.utc),
        nullable=False,
    )

    __table_args__ = (
        CheckConstraint(
            "source IN ('existing', 'new')",
            name="ck_ifood_onboarding_source",
        ),
        CheckConstraint(
            "status IN ('received', 'awaiting_store_approval', 'verifying', "
            "'verified_ready_for_test', 'operational_released', 'rejected', "
            "'expired', 'conflict', 'cancelled')",
            name="ck_ifood_onboarding_status",
        ),
        Index(
            "uq_ifood_onboarding_resume_token_hash",
            "resume_token_hash",
            unique=True,
        ),
        Index("ix_ifood_onboarding_status_created", "status", "created_at"),
        Index("ix_ifood_onboarding_restaurante", "restaurante_id", "status"),
        Index("ix_ifood_onboarding_merchant", "merchant_id", "status"),
        Index("ix_ifood_onboarding_cnpj", "cnpj"),
        Index("ix_ifood_onboarding_expires", "expires_at"),
    )

class MarketplacePaymentMapping(Base):
    """De-para por loja e canal de formas de recebimento externas para internas."""

    __tablename__ = "marketplace_payment_mappings"

    id = Column(String(64), primary_key=True, default=lambda: str(uuid.uuid4()))
    restaurante_id = Column(
        Integer,
        ForeignKey("restaurantes.id", ondelete="CASCADE"),
        default=lambda: current_restaurante_id.get(),
        nullable=False,
    )
    provider = Column(String(32), nullable=False, default="ifood")
    bucket = Column(String(24), nullable=False)  # "prepaid" | "collect_on_delivery" | "review"
    external_method = Column(String(64), nullable=False)
    external_brand = Column(String(64), nullable=False, default="")
    internal_method = Column(String(64), nullable=True)
    internal_active = Column(Boolean, nullable=False, default=True)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.datetime.now(datetime.timezone.utc), nullable=False)
    updated_at = Column(DateTime(timezone=True), default=lambda: datetime.datetime.now(datetime.timezone.utc), nullable=False)

    __table_args__ = (
        Index("ix_marketplace_payment_mappings_tenant_provider", "restaurante_id", "provider", "bucket"),
        Index(
            "uq_marketplace_payment_mapping_key",
            "restaurante_id",
            "provider",
            "bucket",
            "external_method",
            "external_brand",
            unique=True,
        ),
    )


class MarketplaceCatalogLink(Base):
    """Vínculo explícito por loja/canal entre path externo e item local do KÔMA."""

    __tablename__ = "marketplace_catalog_links"

    id = Column(String(64), primary_key=True, default=lambda: str(uuid.uuid4()))
    restaurante_id = Column(
        Integer,
        ForeignKey("restaurantes.id", ondelete="CASCADE"),
        default=lambda: current_restaurante_id.get(),
        nullable=False,
    )
    provider = Column(String(32), nullable=False, default="ifood")
    merchant_id = Column(String(128), nullable=False)
    external_path_key = Column(String(256), nullable=False)
    item_kind = Column(String(24), nullable=False, default="product")
    local_id = Column(String(64), nullable=False)
    external_name = Column(String(200), nullable=True)
    external_code = Column(String(128), nullable=True)
    confirmed_by_operator_id = Column(String(64), nullable=True)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.datetime.now(datetime.timezone.utc), nullable=False)
    updated_at = Column(DateTime(timezone=True), default=lambda: datetime.datetime.now(datetime.timezone.utc), nullable=False)

    __table_args__ = (
        Index(
            "uq_marketplace_catalog_link_path",
            "restaurante_id",
            "provider",
            "merchant_id",
            "external_path_key",
            unique=True,
        ),
    )


class MarketplaceCatalogPendingItem(Base):
    """Fila de itens/opções/complementos externos aguardando vínculo manual."""

    __tablename__ = "marketplace_catalog_pending_items"

    id = Column(String(64), primary_key=True, default=lambda: str(uuid.uuid4()))
    restaurante_id = Column(
        Integer,
        ForeignKey("restaurantes.id", ondelete="CASCADE"),
        default=lambda: current_restaurante_id.get(),
        nullable=False,
    )
    provider = Column(String(32), nullable=False, default="ifood")
    merchant_id = Column(String(128), nullable=False)
    external_path_key = Column(String(256), nullable=False)
    item_kind = Column(String(24), nullable=False, default="product")
    external_order_id = Column(String(128), nullable=True)
    external_name = Column(String(200), nullable=False)
    external_code = Column(String(128), nullable=True)
    error_code = Column(String(32), nullable=False, default="missing_link")
    status = Column(String(24), nullable=False, default="pending")
    occurrences = Column(Integer, nullable=False, default=1)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.datetime.now(datetime.timezone.utc), nullable=False)
    updated_at = Column(DateTime(timezone=True), default=lambda: datetime.datetime.now(datetime.timezone.utc), nullable=False)

    __table_args__ = (
        Index(
            "uq_marketplace_catalog_pending_path",
            "restaurante_id",
            "provider",
            "merchant_id",
            "external_path_key",
            unique=True,
        ),
    )


class IfoodOrderRecovery(Base):
    """Reserva de leitura única e projeção cifrada transitória, fora do envelope."""

    __tablename__ = "ifood_order_recovery"
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id", ondelete="CASCADE"), primary_key=True)
    merchant_id = Column(String(128), primary_key=True)
    order_id = Column(String(128), primary_key=True)
    expires_at = Column(DateTime(timezone=True), nullable=False)
    ciphertext = Column(Text, nullable=True)


class IfoodInboxEvent(Base):
    """Envelope durável de pedido iFood sem payload ou dados de consumidor."""

    __tablename__ = "ifood_inbox_events"

    restaurante_id = Column(
        Integer, ForeignKey("restaurantes.id", ondelete="CASCADE"), primary_key=True,
        default=lambda: current_restaurante_id.get(),
    )
    merchant_id = Column(String(128), primary_key=True)
    event_id = Column(String(128), primary_key=True)
    order_id = Column(String(128), nullable=False)
    code = Column(String(128), nullable=False)
    full_code = Column(String(128), nullable=False)
    occurred_at = Column(DateTime(timezone=True), nullable=False)
    received_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    acknowledged_at = Column(DateTime(timezone=True), nullable=True)
    processing_status = Column(String(24), nullable=False, default="pending", server_default="pending")
    attempts = Column(Integer, nullable=False, default=0, server_default="0")
    next_attempt_at = Column(DateTime(timezone=True), nullable=True)
    locked_by = Column(String(128), nullable=True)
    locked_at = Column(DateTime(timezone=True), nullable=True)
    last_error = Column(Text, nullable=True)
    completed_at = Column(DateTime(timezone=True), nullable=True)

    __table_args__ = (
        Index("ix_ifood_inbox_events_order", "restaurante_id", "merchant_id", "order_id", "occurred_at"),
        Index("ix_ifood_inbox_events_due", "restaurante_id", "processing_status", "next_attempt_at", "occurred_at"),
    )


class ExternalOrderReference(Base):
    """Mapeamento canônico de referências e IDs de pedidos de marketplaces externos."""
    __tablename__ = "external_order_references"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id", ondelete="CASCADE"), default=lambda: current_restaurante_id.get(), nullable=False, index=True)
    provider = Column(String(32), nullable=False)  # "ifood", "99food", "keeta", "whatsapp", "api"
    merchant_id = Column(String(128), nullable=True)
    external_order_id = Column(String(128), nullable=False)
    internal_order_id = Column(String(64), nullable=False)
    raw_payload = Column(JSON, nullable=True)
    created_at = Column(DateTime(timezone=True), default=lambda: datetime.datetime.now(datetime.timezone.utc), nullable=False)

    __table_args__ = (
        Index(
            "uq_external_order_ref_scoped",
            "restaurante_id",
            "provider",
            "merchant_id",
            "external_order_id",
            unique=True,
            sqlite_where=text("merchant_id IS NOT NULL"),
            postgresql_where=text("merchant_id IS NOT NULL"),
        ),
        Index(
            "uq_external_order_ref_legacy",
            "restaurante_id",
            "provider",
            "external_order_id",
            unique=True,
            sqlite_where=text("merchant_id IS NULL"),
            postgresql_where=text("merchant_id IS NULL"),
        ),
        Index("ix_external_order_ref_internal_lookup", "restaurante_id", "internal_order_id"),
    )


class RestaurantDirectPixConfig(Base):
    __tablename__ = "restaurant_direct_pix_configs"
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id", ondelete="CASCADE"), primary_key=True, default=lambda: current_restaurante_id.get())
    enabled = Column(Boolean, nullable=False, default=False)
    key_type = Column(String(16), nullable=False)
    _pix_key = Column("pix_key", Text, nullable=False)
    holder_name = Column(String(25), nullable=False)
    city = Column(String(15), nullable=False)
    accepted_by = Column(String, nullable=False)
    accepted_at = Column(DateTime(timezone=True), nullable=False)
    terms_version = Column(String(32), nullable=False)
    __table_args__ = (CheckConstraint("key_type IN ('cpf','cnpj','phone','email','random')", name="ck_direct_pix_key_type"),)

    @hybrid_property
    def pix_key(self):
        return decrypt_field(self._pix_key)

    @pix_key.setter
    def pix_key(self, value):
        self._pix_key = encrypt_field(value)


class DirectPixFeeInvoice(Base):
    __tablename__ = "direct_pix_fee_invoices"
    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), nullable=False, default=lambda: current_restaurante_id.get())
    period = Column(String(7), nullable=False)
    provider = Column(String(32), nullable=True)
    provider_customer_id = Column(String(100), nullable=True)
    provider_payment_id = Column(String(128), nullable=True)
    external_reference = Column(String(128), nullable=True)
    hosted_invoice_url = Column(String(512), nullable=True)
    provider_status = Column(String(32), nullable=True)
    payment_payload = Column(JSON, nullable=True)
    payment_attempt = Column(Integer, nullable=False, default=0)
    previous_payment_ids = Column(JSON, nullable=True)
    confirmed_at = Column(DateTime(timezone=True), nullable=True)
    paid_at = Column(DateTime(timezone=True), nullable=True)
    subscription_due_at = Column(DateTime(timezone=True), nullable=True)
    due_at = Column(DateTime(timezone=True), nullable=True)
    fees = Column(Numeric(14,2), nullable=False)
    subscription_amount = Column(Numeric(14,2), nullable=False)
    gross_amount = Column(Numeric(14,2), nullable=True)
    provider_fee_amount = Column(Numeric(14,2), nullable=True)
    net_amount = Column(Numeric(14,2), nullable=True)
    status = Column(String(16), nullable=False, default="open")
    created_at = Column(DateTime(timezone=True), nullable=False, default=lambda: datetime.datetime.now(datetime.timezone.utc))
    __table_args__ = (
        UniqueConstraint("restaurante_id","period", name="uq_direct_pix_invoice_period"),
        CheckConstraint(
            "provider IS NULL OR provider IN ('mercado_pago', 'asaas', 'manual_pix')",
            name="ck_direct_pix_fee_invoices_provider",
        ),
        Index(
            "uq_direct_pix_invoices_provider_payment",
            "provider",
            "provider_payment_id",
            unique=True,
            postgresql_where=text("provider IS NOT NULL AND provider_payment_id IS NOT NULL"),
            sqlite_where=text("provider IS NOT NULL AND provider_payment_id IS NOT NULL"),
        ),
        Index(
            "uq_direct_pix_invoices_external_ref",
            "external_reference",
            unique=True,
            postgresql_where=text("external_reference IS NOT NULL"),
            sqlite_where=text("external_reference IS NOT NULL"),
        ),
    )


class DirectPixReceipt(Base):
    __tablename__ = "direct_pix_receipts"
    intent_id = Column(String(36), ForeignKey("online_payment_intents.id"), primary_key=True)
    restaurante_id = Column(Integer, ForeignKey("restaurantes.id"), nullable=False, default=lambda: current_restaurante_id.get())
    bank_reference = Column(String(32), nullable=True)  # NULL: confirmed via manual bank review without a visible bank operation ID
    confirmed_by = Column(String, nullable=False)
    confirmed_at = Column(DateTime(timezone=True), nullable=False)
    fee = Column(Numeric(14,2), nullable=False)
    invoice_id = Column(String(36), ForeignKey("direct_pix_fee_invoices.id"), nullable=True)
    __table_args__ = (
        UniqueConstraint("restaurante_id","bank_reference", name="uq_direct_pix_receipt_reference"),
        Index("ix_direct_pix_receipts_tenant_date", "restaurante_id", "confirmed_at"),
        Index("ix_direct_pix_receipts_invoice_id", "invoice_id").ddl_if(dialect="postgresql"),
    )


class ProductImageRetirement(Base):
    """Durable retention queue; terminal rows prevent reuse after remote deletion."""
    __tablename__ = 'product_image_retirements'
    __table_args__ = (
        UniqueConstraint('restaurante_id', 'object_path', name='uq_image_retirement_object'),
        Index('ix_image_retirement_due', 'restaurante_id', 'state', 'eligible_after'),
    )
    id = Column(Integer, primary_key=True)
    restaurante_id = Column(Integer, ForeignKey('restaurantes.id'), default=lambda: current_restaurante_id.get(), nullable=False)
    object_path = Column(String, nullable=False)
    retired_at = Column(DateTime, nullable=False)
    eligible_after = Column(DateTime, nullable=False)
    state = Column(String, nullable=False, default='pending')
    reason = Column(String, nullable=False, default='replaced')
    attempts = Column(Integer, nullable=False, default=0)
    last_result = Column(String, nullable=True)
    deleted_at = Column(DateTime, nullable=True)


class KomaEventLead(Base):
    """Captação de leads comerciais e institucionais em eventos (ex: Ceará Tech Summit).

    Não é cliente de restaurante (não usa a tabela 'clientes').
    Não possui 'restaurante_id' pois pertence à plataforma KÔMA.
    """
    __tablename__ = "koma_event_leads"
    __table_args__ = (
        UniqueConstraint("event_slug", "whatsapp_normalizado", name="uq_koma_event_leads_event_whatsapp"),
        CheckConstraint(
            "status IN ('new', 'contacted', 'qualified', 'demo_scheduled', 'converted', 'lost')",
            name="ck_koma_event_leads_status",
        ),
        Index("ix_koma_event_leads_event_created", "event_slug", "created_at"),
        Index("ix_koma_event_leads_event_status_created", "event_slug", "status", "created_at"),
    )

    id = Column(Integer, primary_key=True, autoincrement=True)
    nome = Column(String(120), nullable=False)
    whatsapp_raw = Column(String(32), nullable=False)
    whatsapp_normalizado = Column(String(20), nullable=False, index=True)
    empresa_nome = Column(String(120), nullable=True)
    segmento = Column(String(80), nullable=True)
    event_slug = Column(String(64), nullable=False, default="ceara-tech-summit-2026", index=True)
    source = Column(String(32), nullable=False, default="qr_impresso")
    consent_whatsapp = Column(Boolean, nullable=False, default=True)
    consent_at = Column(DateTime(timezone=True), nullable=False)
    consent_version = Column(String(32), nullable=False, default="v1_cearatech_2026")
    status = Column(String(32), nullable=False, default="new")
    last_contact_at = Column(DateTime(timezone=True), nullable=True)
    cidade = Column(String(120), nullable=True)
    quantidade_unidades = Column(Integer, nullable=True)
    sistema_atual = Column(String(120), nullable=True)
    principal_dor = Column(Text, nullable=True)
    interesse = Column(Text, nullable=True)
    melhor_horario_contato = Column(String(120), nullable=True)
    ip_hash = Column(String(64), nullable=True)
    user_agent = Column(String(255), nullable=True)
    notes = Column(Text, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at = Column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False)


class KomaEventLeadHistory(Base):
    """Platform-only commercial audit, independent of restaurant customers."""
    __tablename__ = "koma_event_lead_history"
    __table_args__ = (Index("ix_event_lead_history_lead_id_id", "lead_id", "id"),)

    id = Column(Integer, primary_key=True, autoincrement=True)
    lead_id = Column(Integer, ForeignKey("koma_event_leads.id", ondelete="CASCADE"), nullable=False)
    actor = Column(String(255), nullable=False)
    changes = Column(JSON, nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


@event.listens_for(KomaEventLeadHistory, "before_update")
@event.listens_for(KomaEventLeadHistory, "before_delete")
def block_event_lead_history_mutation(mapper, connection, target):
    raise PermissionError("Lead history is immutable.")


class KomaEventVisit(Base):
    __tablename__ = "koma_event_visits"
    visit_id = Column(String(36), primary_key=True)
    event_slug = Column(String(64), nullable=False, index=True)
    source = Column(String(32), nullable=False)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class KomaEventAttribution(Base):
    __tablename__ = "koma_event_attributions"
    signup_id = Column(String(36), primary_key=True)
    lead_id = Column(Integer, ForeignKey("koma_event_leads.id"), nullable=False, index=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now(), nullable=False)


# Registra modelos modulares B8 no Base.metadata para create_all e testes de infraestrutura.
from . import b8_finance_models as _b8_finance_models  # noqa: E402, F401
from . import b8_supply_models as _b8_supply_models  # noqa: E402, F401
