'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./helpers');

const BODY = { accountId: 7, inboxName: 'Ventas', phone: '5215512345678', record: false, method: 'qr' };
const PATH = '/inbox/import-status?accountId=7&inboxId=100';

async function provisioned(opts) {
  const s = await setup(opts);
  assert.equal((await s.call('POST', '/provision', { body: BODY })).status, 201);
  return s;
}

test('import-status: solo estado, cantidad y hora de fin en milisegundos', async () => {
  const s = await provisioned();
  try {
    const get = async (v) => { s.ac.state.importStatus = v; const r = await s.call('GET', PATH); assert.equal(r.status, 200); return r.json; };
    assert.deepEqual(await get({ state: 'running', conversations: 85, startedAt: '2027-01-01T10:00:00Z', finishedAt: null, extra: 'x' }),
      { state: 'running', conversations: 85, finishedAt: null });
    const finishedAt = '2027-01-01T10:42:00Z';
    assert.equal((await get({ state: 'done', conversations: 2, finishedAt })).finishedAt, Date.parse(finishedAt));
    assert.deepEqual(await get({ state: '<b>', conversations: '<img>', finishedAt: 'nunca' }), { state: 'none', conversations: 0, finishedAt: null });
    // CallFull sin la ruta (404) o que responde algo que no es JSON
    assert.equal((await get(undefined)).state, 'none');
    assert.equal((await get(null)).state, 'none');
  } finally { await s.close(); }
});

test('import-status: un agente o una bandeja de otra cuenta, rechazados', async () => {
  const s = await provisioned();
  try {
    s.ac.state.importStatus = { state: 'running', conversations: 1 };
    assert.equal((await s.call('GET', '/inbox/import-status?accountId=8&inboxId=100')).status, 403);
    assert.equal((await s.call('GET', PATH, { devise: {} })).status, 401);
    // bandeja cuyo webhook apunta a una sesión de otra cuenta
    s.ac.state.sessions.get('sess1').chatwoot.account_id = 8;
    assert.equal((await s.call('GET', PATH)).status, 404);
    s.ac.state.sessions.get('sess1').chatwoot.account_id = 7;
    s.cw.state.users['admin@example.com'].role = 'agent';
    const other = await setup({ cwOpts: { users: s.cw.state.users } });
    try { assert.equal((await other.call('GET', PATH)).status, 403); } finally { await other.close(); }
    assert.equal(s.ac.state.calls.filter((c) => c.op === 'importStatus').length, 0, 'CallFull no se consulta');
  } finally { await s.close(); }
});
