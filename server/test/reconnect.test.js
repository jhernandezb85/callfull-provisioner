'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./helpers');

const BODY = { accountId: 7, inboxName: 'Ventas', phone: '5215512345678', record: false, method: 'qr' };

async function provisioned(s) {
  const r = await s.call('POST', '/provision', { body: BODY });
  assert.equal(r.status, 201);
  s.ac.state.calls.length = 0;
}

test('reconectar con QR: pide un QR de la sesión de esa bandeja y sigue el estado hasta conectado', async () => {
  const s = await setup();
  try {
    await provisioned(s);
    const r = await s.call('POST', '/inbox/reconnect', { body: { accountId: 7, inboxId: 100, method: 'qr' } });
    assert.equal(r.status, 201);
    const pairs = s.ac.state.calls.filter((c) => c.op === 'pair');
    assert.equal(pairs.length, 1);
    assert.match(pairs[0].path, /\/api\/sessions\/sess1\/pair$/);
    // no se crea ni se toca nada más
    assert.ok(!s.ac.state.calls.some((c) => ['createSession', 'setChatwoot', 'deleteSession'].includes(c.op)));
    const id = r.json.provisionId;
    let st = await s.call('GET', `/provision/${id}/status`);
    assert.equal(st.json.state, 'starting');
    s.astracalls._onEvent({ type: 'session-qr', sessionId: 'sess1', qr: '2@abc,def,ghi' });
    st = await s.call('GET', `/provision/${id}/status`);
    assert.equal(st.json.state, 'qr');
    assert.equal(st.json.qr, '2@abc,def,ghi');
    s.astracalls._onEvent({ type: 'auth-state', sessionId: 'sess1', state: 'open', paired: true, qr: '' });
    s.astracalls._onEvent({ type: 'session-list', sessions: [{ id: 'sess1', state: 'open', paired: true, jid: '525512345678:12@s.whatsapp.net' }] });
    st = await s.call('GET', `/provision/${id}/status`);
    assert.equal(st.json.state, 'connected');
    assert.equal(st.json.connectedPhone, '525512345678');
    assert.equal(st.json.inboxId, 100);
  } finally { await s.close(); }
});

test('reconectar con código: llama a pairCode con el número y el estado devuelve el código', async () => {
  const s = await setup();
  try {
    await provisioned(s);
    const r = await s.call('POST', '/inbox/reconnect', { body: { accountId: 7, inboxId: 100, method: 'code', phone: '+52 1 55 1234 5678' } });
    assert.equal(r.status, 201);
    const pc = s.ac.state.calls.filter((c) => c.op === 'pairCode');
    assert.equal(pc.length, 1);
    assert.match(pc[0].path, /\/api\/sessions\/sess1\/pair-code$/);
    assert.equal(JSON.stringify(pc[0].body).includes('5215512345678'), true);
    const st = await s.call('GET', `/provision/${r.json.provisionId}/status`);
    assert.equal(st.json.state, 'code');
    assert.equal(st.json.code, 'ABCD1234');
  } finally { await s.close(); }
});

test('reconectar: validaciones (método, número para código)', async () => {
  const s = await setup();
  try {
    await provisioned(s);
    assert.equal((await s.call('POST', '/inbox/reconnect', { body: { accountId: 7, inboxId: 100, method: 'otro' } })).status, 400);
    assert.equal((await s.call('POST', '/inbox/reconnect', { body: { accountId: 7, inboxId: 100, method: 'code' } })).status, 400);
    assert.equal(s.ac.state.calls.filter((c) => c.op === 'pair' || c.op === 'pairCode').length, 0);
  } finally { await s.close(); }
});

test('reconectar: bandeja sin sesión enlazada → 404 claro; bandeja de otra cuenta → rechazada', async () => {
  const s = await setup();
  try {
    await provisioned(s);
    s.cw.state.inboxes.set(555, { name: 'Web', channel: { type: 'api', webhook_url: 'https://otro.example.com/hook' } });
    const r = await s.call('POST', '/inbox/reconnect', { body: { accountId: 7, inboxId: 555, method: 'qr' } });
    assert.equal(r.status, 404);
    assert.match(r.json.error, /no está conectada/);
    // bandeja propia que apunta (a mano) a la sesión de otra bandeja: no da acceso
    s.cw.state.inboxes.set(777, { name: 'Ataque', channel: { type: 'api', webhook_url: 'https://calls.example.com/api/sessions/sess1/chatwoot/webhook' } });
    assert.equal((await s.call('POST', '/inbox/reconnect', { body: { accountId: 7, inboxId: 777, method: 'qr' } })).status, 404);
    // cuenta a la que el usuario no pertenece
    const o = await s.call('POST', '/inbox/reconnect', { body: { accountId: 8, inboxId: 100, method: 'qr' } });
    assert.ok(o.status === 403 || o.status === 404, 'status ' + o.status);
    assert.equal(s.ac.state.calls.filter((c) => c.op === 'pair' || c.op === 'pairCode').length, 0);
  } finally { await s.close(); }
});

const opsOf = (s) => s.ac.state.calls.map((c) => c.op).filter((op) => ['logout', 'pair', 'pairCode'].includes(op));
const RECONNECT = { accountId: 7, inboxId: 100, method: 'qr' };

test('desconectar: hace logout de la sesión de esa bandeja y no borra nada', async () => {
  const s = await setup();
  try {
    await provisioned(s);
    Object.assign(s.ac.state.sessions.get('sess1'), { paired: true, state: 'open' });
    const r = await s.call('POST', '/inbox/disconnect', { body: { accountId: 7, inboxId: 100 } });
    assert.equal(r.status, 200);
    assert.equal(r.json.connected, false);
    const out = s.ac.state.calls.filter((c) => c.op === 'logout');
    assert.equal(out.length, 1);
    assert.match(out[0].path, /\/api\/sessions\/sess1\/logout$/);
    assert.ok(!s.ac.state.calls.some((c) => ['deleteSession', 'setChatwoot', 'release'].includes(c.op)));
    assert.ok(!s.cw.state.calls.some((c) => c.method === 'DELETE' || c.method === 'PATCH' && c.body && c.body.channel));
  } finally { await s.close(); }
});

test('desconectar: bandeja de otra cuenta, ajena o sin sesión → rechazada sin logout', async () => {
  const s = await setup();
  try {
    await provisioned(s);
    s.cw.state.inboxes.set(777, { name: 'Ataque', channel: { type: 'api', webhook_url: 'https://calls.example.com/api/sessions/sess1/chatwoot/webhook' } });
    assert.equal((await s.call('POST', '/inbox/disconnect', { body: { accountId: 7, inboxId: 777 } })).status, 404);
    assert.equal((await s.call('POST', '/inbox/disconnect', { body: { accountId: 8, inboxId: 100 } })).status, 403);
    assert.equal((await s.call('POST', '/inbox/disconnect', { body: { accountId: 7, inboxId: 100 }, devise: null })).status, 401);
    s.cw.state.users['admin@example.com'].role = 'agent';
    s.provisioner.profileCache.clear();
    assert.equal((await s.call('POST', '/inbox/disconnect', { body: { accountId: 7, inboxId: 100 } })).status, 403);
    assert.deepEqual(opsOf(s), []);
  } finally { await s.close(); }
});

test('reconectar un número vinculado y sin conexión: logout y después pair', async () => {
  const s = await setup();
  try {
    await provisioned(s);
    Object.assign(s.ac.state.sessions.get('sess1'), { paired: true, state: 'connecting' });
    assert.equal((await s.call('POST', '/inbox/reconnect', { body: RECONNECT })).status, 201);
    assert.deepEqual(opsOf(s), ['logout', 'pair']);
    s.ac.state.calls.length = 0;
    Object.assign(s.ac.state.sessions.get('sess1'), { paired: true, state: 'connecting' });
    await s.call('POST', '/inbox/reconnect', { body: { ...RECONNECT, method: 'code', phone: '5215512345678' } });
    assert.deepEqual(opsOf(s), ['logout', 'pairCode']);
  } finally { await s.close(); }
});

test('reconectar un número ya conectado: no desvincula ni empareja', async () => {
  const s = await setup();
  try {
    await provisioned(s);
    Object.assign(s.ac.state.sessions.get('sess1'), { paired: true, state: 'open' });
    const r = await s.call('POST', '/inbox/reconnect', { body: RECONNECT });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { connected: true });
    assert.deepEqual(opsOf(s), []);
  } finally { await s.close(); }
});

test('reconectar durante un corte breve: si vuelve sola, ni desvincula ni empareja', async () => {
  const s = await setup();
  try {
    await provisioned(s);
    const sess = s.ac.state.sessions.get('sess1');
    Object.assign(sess, { paired: true, state: 'connecting' });
    const list = s.provisioner.ac.listSessions.bind(s.provisioner.ac);
    let reads = 0;
    s.provisioner.ac.listSessions = async () => { const out = await list(); if (++reads === 2) sess.state = 'open'; return out; };
    const r = await s.call('POST', '/inbox/reconnect', { body: RECONNECT });
    assert.deepEqual(r.json, { connected: true });
    assert.equal(reads, 3);
    assert.deepEqual(opsOf(s), []);
  } finally { await s.close(); }
});

test('reconectar: si no se puede leer el estado, 502 sin desvincular', async () => {
  const s = await setup();
  try {
    await provisioned(s);
    Object.assign(s.ac.state.sessions.get('sess1'), { paired: true, state: 'connecting' });
    s.ac.state.fail = 'list';
    assert.equal((await s.call('POST', '/inbox/reconnect', { body: RECONNECT })).status, 502);
    assert.deepEqual(opsOf(s), []);
  } finally { await s.close(); }
});

// escanea un teléfono: CallFull queda conectado y guarda ese número como lastJid
async function scan(s, phone) {
  const jid = `${phone}:3@s.whatsapp.net`;
  Object.assign(s.ac.state.sessions.get('sess1'), { paired: true, state: 'open', jid, lastJid: jid });
  s.astracalls._onEvent({ type: 'auth-state', sessionId: 'sess1', state: 'open', paired: true, qr: '' });
  s.astracalls._onEvent({ type: 'session-list', sessions: [{ id: 'sess1', state: 'open', paired: true, jid }] });
}

async function reconnectAndScan(s, phone, body = RECONNECT) {
  const r = await s.call('POST', '/inbox/reconnect', { body });
  assert.equal(r.status, 201);
  await scan(s, phone);
  const path = `/provision/${r.json.provisionId}/status`;
  return { path, st: (await s.call('GET', path)).json };
}

const OWN = '525512345678';
const OTHER = '5219999999999';

test('reconectar con QR: otro número se rechaza y después entra el de la bandeja', async () => {
  const s = await setup();
  try {
    await provisioned(s);
    s.ac.state.sessions.get('sess1').lastJid = `${OWN}:12@s.whatsapp.net`;
    const bad = await reconnectAndScan(s, OTHER);
    assert.equal(bad.st.state, 'mismatch');
    assert.equal(bad.st.scannedPhone, OTHER);
    assert.equal(bad.st.expectedPhone, OWN);
    assert.equal((await s.call('GET', bad.path)).json.expectedPhone, OWN);
    assert.equal(s.ac.state.calls.filter((c) => c.op === 'logout').length, 1);
    assert.ok(!s.ac.state.calls.some((c) => c.op === 'deleteSession'));
    // CallFull ya tiene el número equivocado como lastJid: se sigue esperando el de la bandeja
    assert.equal((await reconnectAndScan(s, OWN)).st.state, 'connected');
    assert.equal(s.provisioner.expectedPhones.size, 0);
  } finally { await s.close(); }
});

test('reconectar con código: se puede cambiar de número, también tras un rechazo con QR', async () => {
  const s = await setup();
  try {
    await provisioned(s);
    s.ac.state.sessions.get('sess1').lastJid = `${OWN}:12@s.whatsapp.net`;
    assert.equal((await reconnectAndScan(s, OTHER)).st.state, 'mismatch');
    const ok = await reconnectAndScan(s, OTHER, { ...RECONNECT, method: 'code', phone: OTHER });
    assert.equal(ok.st.state, 'connected');
    assert.equal(s.provisioner.expectedPhones.size, 0);
  } finally { await s.close(); }
});

test('desconectar y reconectar: si CallFull falla, el cliente no ve el error técnico', async () => {
  const s = await setup();
  try {
    await provisioned(s);
    for (const [op, path, body] of [['logout', '/inbox/disconnect', { accountId: 7, inboxId: 100 }], ['pair', '/inbox/reconnect', RECONNECT]]) {
      s.ac.state.fail = op;
      const r = await s.call('POST', path, { body });
      assert.equal(r.status, 502);
      assert.doesNotMatch(r.json.error, /api|POST|HTTP|boom/i);
    }
    assert.ok(s.logs.some(([level, , meta]) => level === 'warn' && meta && meta.detail === 'boom pair'));
  } finally { await s.close(); }
});

test('cancelar una reconexión NO borra la sesión ni la bandeja', async () => {
  const s = await setup();
  try {
    await provisioned(s);
    const r = await s.call('POST', '/inbox/reconnect', { body: { accountId: 7, inboxId: 100, method: 'qr' } });
    const c = await s.call('DELETE', `/provision/${r.json.provisionId}`);
    assert.equal(c.json.state, 'cancelled');
    assert.ok(s.ac.state.sessions.has('sess1'));
    assert.ok(!s.ac.state.calls.some((x) => x.op === 'deleteSession'));
    assert.ok(!s.cw.state.calls.some((x) => x.method === 'DELETE'));
  } finally { await s.close(); }
});
