'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./helpers');

const BODY = { accountId: 7, inboxName: 'Ventas', phone: '5215512345678', record: false, method: 'qr' };
const GET = '/inbox/labels-sync?accountId=7&inboxId=100';
const POST = { body: { accountId: 7, inboxId: 100 } };
const EMPTY = { stage: 'labels', labels: null, done: 0, total: 0, existing: 0, created: 0, conversationsLabeled: 0, withoutPhone: 0, updated: null, failed: 0, finishedAt: null, reason: '' };

async function provisioned(opts) {
  const s = await setup(opts);
  assert.equal((await s.call('POST', '/provision', { body: BODY })).status, 201);
  return s;
}
const starts = (s) => s.ac.state.calls.filter((c) => c.op === 'startLabels');

test('labels-sync: estado validado, sin campos de más ni valores inventados', async () => {
  const s = await provisioned();
  try {
    const get = async (v) => { s.ac.state.labels = v; const r = await s.call('GET', GET); assert.equal(r.status, 200); return r.json; };
    const finishedAt = '2027-01-01T10:42:00Z';
    const full = { state: 'done', stage: 'contacts', labels: 6, done: 340, total: 340, existing: 250, created: 90, conversationsLabeled: 245, withoutPhone: 1, updated: 320, failed: 20, finishedAt, reason: '' };
    assert.deepEqual(await get({ ...full, phones: ['x'] }), { ...full, finishedAt: Date.parse(finishedAt) });
    assert.deepEqual(await get({ state: 'ready' }), { ...EMPTY, state: 'ready' });
    assert.deepEqual(await get({ state: '<b>', labels: '6', done: '<img>', total: -1, updated: '0', failed: -1 }), { ...EMPTY, state: 'none' });
    assert.equal((await get({ state: 'done', updated: 0 })).updated, 0, '0 no es lo mismo que ausente');
    for (const reason of ['POST /api/v1/accounts falló', 'HTTP 500', 'ver http://10.0.0.1', 'x'.repeat(301), 5]) {
      assert.equal((await get({ state: 'failed', reason })).reason, '', String(reason));
    }
    assert.equal((await get({ state: 'failed', reason: 'WhatsApp pide esperar' })).reason, 'WhatsApp pide esperar');
    // CallFull sin la ruta: 404, o 405 si solo tiene el POST
    assert.equal((await get(undefined)).state, 'none');
    s.ac.state.labelsStatus = 405;
    assert.equal((await get(undefined)).state, 'none');
    s.ac.state.labelsStatus = 500;
    s.ac.state.labels = undefined;
    assert.equal((await s.call('GET', GET)).status, 502);
  } finally { await s.close(); }
});

test('labels-sync: arranca la sesión de esa bandeja una vez y traduce los rechazos', async () => {
  const s = await provisioned();
  try {
    const r = await s.call('POST', '/inbox/labels-sync', POST);
    assert.equal(r.status, 202);
    assert.deepEqual(r.json, { started: true });
    assert.deepEqual(starts(s).map((c) => [c.path, c.body]), [['/api/sessions/sess1/labels/sync', { dryRun: false }]]);
    assert.ok(s.logs.some(([, m]) => /\[labels\] sincronización pedida/.test(m)));

    const post = async (reply) => { s.ac.state.labelsStart = reply; return s.call('POST', '/inbox/labels-sync', POST); };
    for (const code of [409, 429]) {
      const no = await post([code, { error: 'El número está desconectado' }]);
      assert.equal(no.status, code);
      assert.equal(no.json.error, 'El número está desconectado');
    }
    for (const reply of [[501, { error: 'usa dryRun' }], [500, { error: 'boom' }], [409, { error: 'GET /api/x' }]]) {
      const no = await post(reply);
      assert.equal(no.status, 502);
      assert.match(no.json.error, /No se pudo iniciar la sincronización/);
    }
  } finally { await s.close(); }
});

test('labels-sync: sin sesión, un agente o una bandeja de otra cuenta, rechazados sin tocar CallFull', async () => {
  const s = await provisioned();
  try {
    s.ac.state.labels = { state: 'ready' };
    assert.equal((await s.call('GET', '/inbox/labels-sync?accountId=8&inboxId=100')).status, 403);
    assert.equal((await s.call('POST', '/inbox/labels-sync', { body: { accountId: 8, inboxId: 100 } })).status, 403);
    assert.equal((await s.call('POST', '/inbox/labels-sync', { ...POST, devise: {} })).status, 401);
    // bandeja cuyo webhook apunta a una sesión de otra cuenta
    s.ac.state.sessions.get('sess1').chatwoot.account_id = 8;
    assert.equal((await s.call('GET', GET)).status, 404);
    assert.equal((await s.call('POST', '/inbox/labels-sync', POST)).status, 404);
    s.ac.state.sessions.get('sess1').chatwoot.account_id = 7;
    s.cw.state.users['admin@example.com'].role = 'agent';
    const other = await setup({ cwOpts: { users: s.cw.state.users } });
    try {
      assert.equal((await other.call('GET', GET)).status, 403);
      assert.equal((await other.call('POST', '/inbox/labels-sync', POST)).status, 403);
    } finally { await other.close(); }
    assert.equal(s.ac.state.calls.filter((c) => /Labels/.test(c.op || '')).length, 0);
  } finally { await s.close(); }
});
