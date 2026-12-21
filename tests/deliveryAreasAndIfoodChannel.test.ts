import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { validateDeliveryConfig } from '../src/components/caixa/online-menu/OnlineMenuDeliverySettings';

test('validateDeliveryConfig detects duplicate neighborhoods case-insensitively and preserves valid config', () => {
  const valid = validateDeliveryConfig({
    delivery_ativo: true,
    pedido_minimo: '30',
    pedido_minimo_retirada: false,
    frete_gratis_valor: '120',
    tipo_taxa_entrega: 'bairro',
    taxa_entrega_fixa: '7.5',
    tabela_taxas_bairros: [
      { id: '1', bairro: 'Centro', taxa: '5' },
      { id: '2', bairro: 'Aldeota', taxa: '9' },
    ],
  });
  assert.equal(valid.hasErrors, false);
  assert.equal(valid.freeShippingWarning, null);

  const duplicate = validateDeliveryConfig({
    delivery_ativo: true,
    pedido_minimo: '50',
    pedido_minimo_retirada: false,
    frete_gratis_valor: '40',
    tipo_taxa_entrega: 'bairro',
    taxa_entrega_fixa: '-2',
    tabela_taxas_bairros: [
      { id: 'a', bairro: 'Centro', taxa: '5' },
      { id: 'b', bairro: '  centro ', taxa: '8' },
      { id: 'c', bairro: '', taxa: '12000' },
    ],
  });
  assert.equal(duplicate.hasErrors, true);
  assert.match(duplicate.fixedFeeError || '', /não pode ser negativo/i);
  assert.match(duplicate.rowErrors.a?.bairro || '', /duplicado/i);
  assert.match(duplicate.rowErrors.b?.bairro || '', /duplicado/i);
  assert.match(duplicate.rowErrors.c?.bairro || '', /Informe o nome do bairro/i);
  assert.match(duplicate.rowErrors.c?.taxa || '', /até/i);
  assert.match(duplicate.freeShippingWarning || '', /abaixo do pedido mínimo/i);
});

test('CashierIfoodChannelSettings distinguishes authorization from activation without exposing secrets', () => {
  const ifoodSource = readFileSync('src/components/caixa/settings/CashierIfoodChannelSettings.tsx', 'utf8');
  const integrationsSource = readFileSync('src/components/caixa/settings/CashierIntegrationsSettings.tsx', 'utf8');

  assert.match(ifoodSource, /hasLocalCatalogQueue/);
  assert.match(ifoodSource, /iFood homologado em bancada \/ piloto — não é produção comercial/);
  assert.match(ifoodSource, /Ativação do piloto não confirmada por esta tela/);
  assert.doesNotMatch(ifoodSource, /Produção efetivamente liberada|Canal pronto em produção/);
  assert.match(ifoodSource, /Produção NÃO liberada/);
  assert.match(ifoodSource, /Próxima ação útil/);
  assert.match(ifoodSource, /Vínculos confirmados/);
  assert.match(ifoodSource, /Histórico e estado de sincronização/);
  assert.doesNotMatch(ifoodSource, /client_secret|clientSecret|accessToken|bg-koma-surface|backdrop-blur/);

  assert.match(integrationsSource, /Marketplaces e canais externos/);
  assert.match(integrationsSource, /Integração iFood/);
  assert.doesNotMatch(integrationsSource, /Conector ativo: iFood/);
  assert.doesNotMatch(integrationsSource, /Em breve|backdrop-blur|bg-white|bg-slate-/);
});
