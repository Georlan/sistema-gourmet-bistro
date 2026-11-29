import { expect, test } from '@playwright/test';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';

test('signed Windows manifest enables only the exact release asset; tampering disables it', async ({ page }) => {
  const bytes = Buffer.from('isolated package simulation');
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const repository = 'Georlan/test-distribution';
  const tag = 'print-agent-123-b3364d032105';
  const url = `https://github.com/${repository}/releases/download/${tag}/KOMA-print-agent.zip`;
  const payload = JSON.stringify({ repository, tag, version: '2026.11.24.1',
    source_sha: 'b3364d032105438fb444f942a141a6eec59d25ba',
    asset: 'KOMA-print-agent.zip', sha256: createHash('sha256').update(bytes).digest('hex') });
  const signature = sign('sha256', Buffer.from(payload), privateKey).toString('base64');
  const fixture = { repository, publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    envelope: JSON.stringify({ payload, signature }) };
  await page.addInitScript(value => {
    (window as any).releaseFixture = value;
    if (location.search.includes('tampered')) {
      const envelope = JSON.parse(value.envelope);
      envelope.payload = envelope.payload.replace('2026.11.24.1', '2026.11.25.1');
      (window as any).releaseFixture = { ...value, envelope: JSON.stringify(envelope) };
    }
  }, fixture);
  // Never make a real GitHub request or install anything.
  await page.route(url, route => route.fulfill({ body: bytes, contentType: 'application/zip',
    headers: { 'Content-Disposition': 'attachment; filename=KOMA-print-agent.zip' } }));
  await page.goto('/e2e/fixtures/print-windows-release.html');
  const link = page.getByRole('link', { name: 'Baixar KÔMA Print para Windows' });
  await expect(link).toHaveAttribute('href', url);
  await expect(page.getByText(/abra INSTALAR-KOMA-WINDOWS.cmd/)).toBeVisible();
  await page.getByText('Versão disponível: 2026.11.24.1 · verificar integridade').click();
  await expect(page.getByText(createHash('sha256').update(bytes).digest('hex'), { exact: true })).toBeVisible();
  const downloaded = page.waitForEvent('download');
  await link.click();
  const artifact = await downloaded;
  expect(artifact.suggestedFilename()).toBe('KOMA-print-agent.zip');
  const localCheck = page.getByLabel('Conferir arquivo baixado');
  await localCheck.setInputFiles({name: 'KOMA-print-agent.zip', mimeType: 'application/zip', buffer: bytes});
  await expect(page.getByText('Integridade confirmada: o arquivo corresponde à versão aprovada.')).toBeVisible();
  await localCheck.setInputFiles({name: 'KOMA-print-agent.zip', mimeType: 'application/zip', buffer: Buffer.from('changed')});
  await expect(page.getByText('Não foi possível confirmar a integridade deste arquivo. Não execute o instalador.')).toBeVisible();

  await page.goto('/e2e/fixtures/print-windows-release.html?installed=2026.11.24.0');
  await expect(page.getByRole('link', { name: 'Baixar atualização para Windows' })).toHaveAttribute('href', url);
  await expect(page.getByText(/abra INSTALAR-KOMA-WINDOWS.cmd/)).toBeVisible();
  await expect(page.getByText(/mantém o vínculo e as configurações/)).toBeVisible();
  await expect(page.getByText(/ATUALIZAR-KOMA-WINDOWS.cmd/)).toHaveCount(0);
  await page.goto('/e2e/fixtures/print-windows-release.html?installed');
  await expect(link).toHaveAttribute('href', url);
  await expect(page.getByText(/Não foi possível confirmar a versão instalada/)).toBeVisible();
  for (const version of ['2026.11.24.1', '2026.11.24.2']) {
    await page.goto(`/e2e/fixtures/print-windows-release.html?installed=${version}`);
    await expect(page.getByText('Nenhuma atualização disponível para a versão instalada.')).toBeVisible();
    await expect(page.getByRole('link', { name: /Baixar/ })).toHaveCount(0);
  }
  await page.goto('/e2e/fixtures/print-windows-release.html?tampered=1');
  await expect(page.getByText('Download indisponível: nenhuma versão oficial com metadados assinados foi validada.')).toBeVisible();
  await expect(page.getByRole('button', { name: /Baixar.*Windows/ })).toHaveCount(0);
  await expect(link).toHaveCount(0);
});
