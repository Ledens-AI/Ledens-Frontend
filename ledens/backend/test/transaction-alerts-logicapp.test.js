import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTransactionAlertsLogicApp } from '../../infra/build-transaction-alerts-logicapp.mjs';

// La Logic App que entrega la cola de correos (códigos de verificación, enlaces de contraseña,
// invitaciones, avisos) debe consultarla cada minuto: con más espera el código de 6 cifras del
// formulario de inmuebles llegaría casi cuando ya está a punto de caducar.
test('transaction alerts Logic App polls the queue every minute, one run at a time', () => {
  const def = buildTransactionAlertsLogicApp({ state: 'Enabled' }).properties.definition;
  const triggers = Object.values(def.triggers);
  assert.equal(triggers.length, 1);
  assert.deepEqual(triggers[0].recurrence, { frequency: 'Minute', interval: 1 });
  assert.equal(triggers[0].runtimeConfiguration.concurrency.runs, 1);
  assert.deepEqual(Object.keys(def.actions).slice(0, 2), ['Get_ingest_token', 'Claim_messages']);
});

test('the builder never enables the workflow by itself (the deploy script decides)', () => {
  assert.equal(buildTransactionAlertsLogicApp().properties.state, 'Disabled');
  assert.equal(buildTransactionAlertsLogicApp({ state: 'Enabled' }).properties.state, 'Enabled');
  assert.throws(() => buildTransactionAlertsLogicApp({ state: 'x' }), /invalid_state/);
});
