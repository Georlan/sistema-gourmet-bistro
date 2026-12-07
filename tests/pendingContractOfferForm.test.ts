import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import PendingContractOfferForm from '../src/components/assinatura/PendingContractOfferForm';
import { contractLegalBundle } from '../src/legal/legalEvidence';

test('pending contract renders the current legal bundle including bullet-only sections', () => {
  const docs = Object.values(contractLegalBundle());
  assert.ok(docs.some(doc => doc.sections.some(section =>
    !section.paragraphs?.length && Boolean(section.bullets?.length))),
  'fixture must exercise the original crash');

  const html = renderToStaticMarkup(createElement(PendingContractOfferForm, {
    token: 'synthetic-token',
    pendingOffer: {
      required: true,
      plan: 'founders',
      planLabel: 'KÔMA Founders',
      billingCycle: 'mensal',
      expectedAmount: '79.90',
      canAccept: true,
      prefill: { restaurantName: 'Restaurante sintético' },
    },
    onAccepted: () => { throw new Error('render must not accept a contract'); },
  }));

  const escapeText = (value: string) =>
    renderToStaticMarkup(createElement('span', null, value)).slice(6, -7);
  for (const doc of docs) {
    assert.ok(html.includes(escapeText(doc.title)), doc.title);
    for (const section of doc.sections) {
      assert.ok(html.includes(escapeText(section.title)), section.title);
      for (const paragraph of section.paragraphs ?? []) {
        assert.ok(html.includes(escapeText(paragraph)), section.title);
      }
      for (const bullet of section.bullets ?? []) {
        assert.ok(html.includes(escapeText(`• ${bullet}`)), section.title);
      }
    }
  }
  assert.match(html, /Confirmar aceite contratual/);
});
