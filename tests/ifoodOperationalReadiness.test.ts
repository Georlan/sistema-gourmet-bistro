import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  IfoodOperationalReadinessView, formatIfoodQueueAge, parseIfoodOperationalSnapshot,
  type IfoodOperationalSnapshot,
} from '../src/components/caixa/settings/IfoodOperationalReadiness.js';

const fixture: IfoodOperationalSnapshot = {
  authorization_state: 'authorized', binding_environment: 'production',
  worker_status: 'not_proven', evidence_environment: 'unverified',
  checked_at: '2027-01-01T20:00:00+00:00', last_received_at: '2027-01-01T19:00:00+00:00',
  last_acknowledged_at: null, last_reference_at: null, last_linked_order_at: null,
  queue: {pending_count: 3, retry_pending_count: 1, processing_count: 1, needs_review_count: 2, dead_letter_count: 0, oldest_pending_age_seconds: 90000},
  window_metrics: {sampled_count: 500, sample_limit: 500, window_hours: 24, sample_truncated: true},
};

test('renders authorization, evidence limitations and backlog without a healthy motor claim', () => {
  assert.ok(parseIfoodOperationalSnapshot(fixture));
  const html = renderToStaticMarkup(React.createElement(IfoodOperationalReadinessView, { snapshot:fixture }));
  for (const text of ['Autorizado', 'Comercial', 'Motor não comprovado', 'ambiente de cada evento', 'dos pendentes', '1 d 1 h', 'Sem registro', 'ACK', 'não confirma exibição no Kanban', 'amostra limitada']) {
    assert.ok(html.includes(text), text);
  }
  assert.ok(!html.includes('Operando'));
  assert.ok(!html.includes('Motor ativo'));
  assert.ok(!html.includes('Configurar webhook'));
});

test('inactive and ambiguous bindings are unavailable rather than showing zero', () => {
  for (const authorization_state of ['authorized_inactive', 'ambiguous', 'pending'] as const) {
    const snapshot = {...fixture, authorization_state, queue:null, window_metrics:null, last_received_at:null};
    assert.ok(parseIfoodOperationalSnapshot(snapshot));
    const html = renderToStaticMarkup(React.createElement(IfoodOperationalReadinessView, { snapshot, onBackToPreview:()=>{} }));
    assert.ok(html.includes('fila fica indisponível') || html.includes('Confira a unidade correta'));
    assert.ok(html.includes('Conferir prévia de preparação'));
    assert.ok(!html.includes('Fila local de eventos'));
  }
});

test('rejects malformed, inconsistent or unverified-as-healthy snapshots', () => {
  for (const payload of [{...fixture, worker_status:'active'}, {...fixture, evidence_environment:'verified'}, {...fixture, checked_at:'not-a-date'}, {...fixture, queue:{...fixture.queue, pending_count:-1}}, {...fixture, queue:{...fixture.queue, retry_pending_count:8}}, {...fixture, authorization_state:'pending'}, {...fixture, binding_environment:null}]) {
    assert.equal(parseIfoodOperationalSnapshot(payload), null);
  }
  assert.equal(formatIfoodQueueAge(null), 'Sem pendência');
  assert.equal(formatIfoodQueueAge(0), 'Menos de 1 min');
  assert.equal(formatIfoodQueueAge(3660), '1 h 1 min');
});
