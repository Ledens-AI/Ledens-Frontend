import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MODEL, asistenteModel, presupuestosModel, ganttModel, partidaAgenteModel } from '../src/ai/models.js';
import { AsistenteService } from '../src/asistente/agente.js';
import { PartidaAgenteService } from '../src/presupuestos/partidaAgente.js';

// Model configuration (src/ai/models.js): one default, one variable for every
// agent, one per agent; and the parameters sent with another model.
const AGENTS = { ASISTENTE_MODEL: asistenteModel, AGENTE_PRESUPUESTOS_MODEL: presupuestosModel, GANTT_AGENTE_MODEL: ganttModel, PARTIDAS_AGENTE_MODEL: partidaAgenteModel };
const VARS = ['AGENTES_MODEL', ...Object.keys(AGENTS)];
const saved = Object.fromEntries(VARS.map((v) => [v, process.env[v]]));
beforeEach(() => { for (const v of VARS) delete process.env[v]; });
after(() => { for (const [v, x] of Object.entries(saved)) { if (x === undefined) delete process.env[v]; else process.env[v] = x; } });

test('every agent defaults to Claude Haiku 5.5', () => {
  assert.equal(DEFAULT_MODEL, 'claude-haiku-5-5');
  for (const model of Object.values(AGENTS)) assert.equal(model(), 'claude-haiku-5-5');
});

test('AGENTES_MODEL changes them all and the variable of an agent wins over it', () => {
  process.env.AGENTES_MODEL = 'claude-sonnet-5-5';
  for (const model of Object.values(AGENTS)) assert.equal(model(), 'claude-sonnet-5-5');
  for (const [variable, model] of Object.entries(AGENTS)) {
    process.env[variable] = 'claude-opus-5-5';
    assert.equal(model(), 'claude-opus-5-5', variable);
    delete process.env[variable];
  }
});

const sent = () => {
  const bodies = [];
  const create = async (body) => { bodies.push(body); return { content: [] }; };
  const stream = (body) => ({ finalMessage: () => create(body) }); // the partida agent's research
  return { bodies, anthropic: { beta: { messages: { create, stream } } } };
};
const user = { id: 'u', role: 'admin' };
const calls = (anthropic) => {
  const partidas = new PartidaAgenteService({}, user, { anthropic });
  return [() => new AsistenteService({}, user, { anthropic }).call([]), () => partidas.call([], null), () => partidas.call([], null, true)];
};

test('by default no request asks for server-side fallback; Opus 5.5 by variable gets it back', async () => {
  let fake = sent();
  for (const call of calls(fake.anthropic)) await call();
  assert.deepEqual(fake.bodies.map((b) => [b.model, b.output_config.effort, b.fallbacks, b.betas]),
    ['medium', 'high', 'low'].map((effort) => ['claude-haiku-5-5', effort, undefined, undefined]));

  process.env.AGENTES_MODEL = 'claude-opus-5-5';
  fake = sent();
  for (const call of calls(fake.anthropic)) await call();
  assert.ok(fake.bodies.every((b) => b.model === 'claude-opus-5-5' && b.fallbacks === 'default' && b.betas.length === 1));
});

test('a model without effort support is called without it', async () => {
  process.env.AGENTES_MODEL = 'claude-haiku-4-5';
  const fake = sent();
  for (const call of calls(fake.anthropic)) await call();
  assert.ok(fake.bodies.every((b) => b.output_config === undefined && b.fallbacks === undefined));
});

test('a stored fallback block keeps its beta on a model without fallbacks', async () => {
  const fake = sent();
  await new AsistenteService({}, user, { anthropic: fake.anthropic }).call([{ role: 'assistant', content: [{ type: 'fallback' }, { type: 'text', text: 'x' }] }]);
  assert.deepEqual(fake.bodies[0].betas, ['server-side-fallback-2026-07-01']);
  assert.equal(fake.bodies[0].fallbacks, undefined);
});
