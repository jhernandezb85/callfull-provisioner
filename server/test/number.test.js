'use strict';

// T27: número que ya existe en CallFull, comprobación del teléfono escaneado, mover bandeja,
// bandeja API con webhook sin número y conexión rota.

const test = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./helpers');

const PHONE = '5215512345678';
const BODY = { accountId: 7, inboxName: 'Ventas', phone: PHONE, record: false, method: 'qr' };
const WRITES = ['createSession', 'setChatwoot', 'setRecording', 'pair', 'pairCode', 'deleteSession', 'logout', 'release'];
const writes = (ac) => ac.state.calls.map((c) => c.op).filter((o) => WRITES.includes(o));
const WEBHOOK = (sid) => `https://calls.example.com/api/sessions/${sid}/chatwoot/webhook`;

/** Sesión de CallFull. chatwoot: { account_id, inbox_id, url? } */
function addSession(s, sid, { jid = '', lastJid = '', name = 'Viejo', chatwoot, protectedS = false, paired = false } = {}) {
  s.ac.state.sessions.set(sid, {
    name, jid, lastJid, paired, state: paired ? 'open' : 'logged_out', protected: protectedS,
    ...(chatwoot ? { chatwoot: { url: s.cfg.chatwootUrl, ...chatwoot } } : {}),
  });
}
function addOrphan(s, sid, { accountId = 7, purgeIn = 3600000 } = {}) {
  const x = s.ac.state.sessions.get(sid);
  s.ac.state.orphans.push({ sessionId: sid, name: x.name, phone: PHONE, chatwootUrl: x.chatwoot.url, accountId, orphanSince: Date.now() - 1000, purgeAt: Date.now() + purgeIn });
}
const connect = (s, sid, jid) => {
  s.astracalls._onEvent({ type: 'auth-state', sessionId: sid, state: 'open', paired: true, qr: '' });
  s.astracalls._onEvent({ type: 'session-list', sessions: [{ id: sid, state: 'open', paired: true, jid }] });
};
const status = (s, id) => s.call('GET', `/provision/${id}/status`);

// ---------- el número ya existe en CallFull ----------

test('existe sin bandeja (huérfana dentro del plazo): 409 number_exists y no se crea nada', async () => {
  const s = await setup();
  try {
    addSession(s, 'old1', { lastJid: PHONE + ':3@s.whatsapp.net', chatwoot: { account_id: 7, inbox_id: 99 } });
    addOrphan(s, 'old1');
    const r = await s.call('POST', '/provision', { body: BODY });
    assert.equal(r.status, 409);
    assert.equal(r.json.code, 'number_exists');
    assert.equal(r.json.sessionId, 'old1');
    assert.match(r.json.error, /todavía se puede recuperar, con su historial/);
    assert.equal(writes(s.ac).length, 0);
    assert.equal(s.cw.state.inboxes.size, 0);
  } finally { await s.close(); }
});

test('existe desconectado y sin Chatwoot: se ofrece recuperarlo', async () => {
  const s = await setup();
  try {
    addSession(s, 'idle1', { lastJid: PHONE + ':3@s.whatsapp.net' });
    const r = await s.call('POST', '/provision', { body: BODY });
    assert.equal(r.status, 409);
    assert.equal(r.json.code, 'number_exists');
    assert.equal(r.json.connected, false);
    assert.equal(writes(s.ac).length, 0);
  } finally { await s.close(); }
});

test('conectado y sin Chatwoot (puede ser de otro cliente): no se ofrece nada y no se toca antes del QR', async () => {
  const s = await setup({ env: { MAX_SESSIONS_PER_ACCOUNT: '5' } });
  try {
    addSession(s, 'live1', { jid: PHONE + ':3@s.whatsapp.net', paired: true });
    const r = await s.call('POST', '/provision', { body: BODY });
    assert.equal(r.status, 201, 'sigue el flujo normal como número nuevo');
    assert.deepEqual(writes(s.ac), ['createSession', 'setChatwoot']);
    assert.ok(!writes(s.ac).includes('logout'));
    // quien lo pida directo con ese id tampoco puede recuperarla
    const rec = await s.call('POST', '/provision', { body: { ...BODY, inboxName: 'B', recoverSessionId: 'live1' } });
    assert.equal(rec.status, 404);
    assert.equal(rec.json.code, 'recover_not_found');
    assert.ok(!writes(s.ac).includes('logout'));
  } finally { await s.close(); }
});

test('el mismo número con otro prefijo de país (52 / 521) se reconoce', async () => {
  const s = await setup();
  try {
    addSession(s, 'idle1', { lastJid: '525512345678:3@s.whatsapp.net' });
    const r = await s.call('POST', '/provision', { body: BODY });
    assert.equal(r.json.code, 'number_exists');
  } finally { await s.close(); }
});

test('bandeja activa en esta misma cuenta: dice cuál y no crea nada', async () => {
  const s = await setup();
  try {
    s.cw.state.inboxes.set(55, { name: 'Soporte', channel: { type: 'api', webhook_url: WEBHOOK('act1') } });
    addSession(s, 'act1', { jid: PHONE + ':1@s.whatsapp.net', paired: true, chatwoot: { account_id: 7, inbox_id: 55 } });
    const r = await s.call('POST', '/provision', { body: BODY });
    assert.equal(r.status, 409);
    assert.equal(r.json.code, 'number_in_inbox');
    assert.equal(r.json.inboxId, 55);
    assert.match(r.json.error, /ya está conectado en la bandeja «Soporte»/);
    assert.equal(writes(s.ac).length, 0);
    // con "Conectar como nuevo" tampoco: sigue activo allí
    const again = await s.call('POST', '/provision', { body: { ...BODY, asNew: true } });
    assert.equal(again.json.code, 'number_in_inbox');
  } finally { await s.close(); }
});

test('bandeja activa en otra cuenta u otro Chatwoot: no se revela nada de la otra cuenta', async () => {
  const s = await setup();
  try {
    addSession(s, 'ajena', { jid: PHONE + ':1@s.whatsapp.net', paired: true, chatwoot: { account_id: 8, inbox_id: 12 } });
    let r = await s.call('POST', '/provision', { body: BODY });
    assert.equal(r.status, 409);
    assert.equal(r.json.code, 'number_other_account');
    assert.equal(r.json.error, 'Este número ya está conectado en otra cuenta. Desconéctalo allí primero.');
    assert.deepEqual(Object.keys(r.json).sort(), ['code', 'error']);
    s.ac.state.sessions.delete('ajena');
    addSession(s, 'otroCrm', { jid: PHONE + ':1@s.whatsapp.net', paired: true, chatwoot: { account_id: 7, inbox_id: 12, url: 'https://otro-crm.example.com' } });
    r = await s.call('POST', '/provision', { body: { ...BODY, asNew: true } });
    assert.equal(r.json.code, 'number_other_account');
    // huérfana de otra cuenta: tampoco se ofrece recuperarla ni se da su id
    s.ac.state.sessions.delete('otroCrm');
    addSession(s, 'orfAjena', { lastJid: PHONE + ':1@s.whatsapp.net', chatwoot: { account_id: 8, inbox_id: 12 } });
    addOrphan(s, 'orfAjena', { accountId: 8 });
    r = await s.call('POST', '/provision', { body: BODY });
    assert.equal(r.json.code, 'number_other_account');
    assert.ok(!JSON.stringify(r.json).includes('orfAjena'));
    assert.equal(writes(s.ac).length, 0);
  } finally { await s.close(); }
});

test('el número no existe (o ya se limpió): flujo normal como número nuevo', async () => {
  const s = await setup();
  try {
    addSession(s, 'otro', { lastJid: '5219999999999:1@s.whatsapp.net' });
    const r = await s.call('POST', '/provision', { body: BODY });
    assert.equal(r.status, 201);
    assert.deepEqual(writes(s.ac), ['createSession', 'setChatwoot']);
  } finally { await s.close(); }
});

// ---------- Recuperar / Conectar como nuevo ----------

test('Recuperar una huérfana de esta cuenta que sigue conectada: la reusa, la desvincula y pide QR nuevo', async () => {
  const s = await setup();
  try {
    addSession(s, 'live1', { jid: PHONE + ':3@s.whatsapp.net', paired: true, chatwoot: { account_id: 7, inbox_id: 99 } });
    addOrphan(s, 'live1');
    const r = await s.call('POST', '/provision', { body: { ...BODY, recoverSessionId: 'live1' } });
    assert.equal(r.status, 201);
    assert.deepEqual(writes(s.ac), ['setChatwoot', 'logout', 'pair'], 'sin sesión nueva; logout antes del QR (es de esta cuenta)');
    assert.match(s.ac.state.calls.find((c) => c.op === 'setChatwoot').path, /\/sessions\/live1\/chatwoot$/);
    assert.equal([...s.cw.state.inboxes.values()][0].channel.webhook_url, WEBHOOK('live1'));
  } finally { await s.close(); }
});

test('Recuperar una desconectada sin Chatwoot: se reusa y, si el QR no coincide, se revierte sin tocar nada más', async () => {
  const s = await setup();
  try {
    addSession(s, 'idle1', { lastJid: PHONE + ':3@s.whatsapp.net' });
    const r = await s.call('POST', '/provision', { body: { ...BODY, recoverSessionId: 'idle1' } });
    assert.equal(r.status, 201);
    assert.deepEqual(writes(s.ac), ['setChatwoot', 'pair']);
    connect(s, 'idle1', '5219999999999:1@s.whatsapp.net');
    assert.equal((await status(s, r.json.provisionId)).json.state, 'mismatch');
    assert.ok(s.ac.state.sessions.has('idle1'), 'no se borra');
    assert.equal(s.cw.state.inboxes.size, 0, 'bandeja nueva revertida');
  } finally { await s.close(); }
});

test('Recuperar una sesión sin bandeja exige que el número escrito coincida', async () => {
  const s = await setup();
  try {
    addSession(s, 'live1', { jid: '5219999999999:3@s.whatsapp.net', paired: true });
    const r = await s.call('POST', '/provision', { body: { ...BODY, recoverSessionId: 'live1' } });
    assert.equal(r.status, 404);
    assert.equal(r.json.code, 'recover_not_found');
    assert.equal(writes(s.ac).length, 0);
  } finally { await s.close(); }
});

test('Conectar como nuevo: sesión nueva y la vieja pasa a limpieza al conectar (si no está protegida)', async () => {
  const s = await setup();
  try {
    addSession(s, 'old1', { lastJid: PHONE + ':3@s.whatsapp.net', chatwoot: { account_id: 7, inbox_id: 99 } });
    addOrphan(s, 'old1');
    const r = await s.call('POST', '/provision', { body: { ...BODY, asNew: true } });
    assert.equal(r.status, 201);
    assert.ok(writes(s.ac).includes('createSession'));
    assert.ok(!writes(s.ac).includes('release'), 'no se suelta antes de conectar');
    connect(s, 'sess1', PHONE + ':9@s.whatsapp.net');
    const st = await status(s, r.json.provisionId);
    assert.equal(st.json.state, 'connected');
    const rel = s.ac.state.calls.filter((c) => c.op === 'release');
    assert.equal(rel.length, 1);
    assert.match(rel[0].path, /\/sessions\/old1\/chatwoot\/release$/);
  } finally { await s.close(); }
});

test('Conectar como nuevo: una sesión protegida no se toca', async () => {
  const s = await setup();
  try {
    addSession(s, 'prot1', { jid: PHONE + ':3@s.whatsapp.net', paired: true, protectedS: true });
    const r = await s.call('POST', '/provision', { body: { ...BODY, asNew: true } });
    assert.equal(r.status, 201);
    connect(s, 'sess1', PHONE + ':9@s.whatsapp.net');
    await status(s, r.json.provisionId);
    assert.ok(!writes(s.ac).includes('release') && !writes(s.ac).includes('logout'));
  } finally { await s.close(); }
});

test('Conectar como nuevo sobre una sesión sin Chatwoot que sigue conectada: se desvincula para no duplicar', async () => {
  const s = await setup();
  try {
    addSession(s, 'live1', { jid: PHONE + ':3@s.whatsapp.net', paired: true });
    const r = await s.call('POST', '/provision', { body: { ...BODY, asNew: true } });
    connect(s, 'sess1', PHONE + ':9@s.whatsapp.net');
    await status(s, r.json.provisionId);
    const calls = s.ac.state.calls.filter((c) => ['release', 'logout'].includes(c.op));
    assert.deepEqual(calls.map((c) => c.op), ['release', 'logout']);
    assert.ok(calls.every((c) => /\/sessions\/live1\//.test(c.path)));
  } finally { await s.close(); }
});

test('sesión ajena conectada sin Chatwoot: solo se suelta tras un QR que coincide, nunca si no coincide ni si está protegida', async () => {
  for (const mode of ['match', 'mismatch', 'protected']) {
    const s = await setup();
    try {
      addSession(s, 'live1', { jid: PHONE + ':3@s.whatsapp.net', paired: true, protectedS: mode === 'protected' });
      const r = await s.call('POST', '/provision', { body: BODY });
      assert.equal(r.status, 201, mode);
      assert.ok(!writes(s.ac).includes('logout') && !writes(s.ac).includes('release'), 'nada antes del QR');
      connect(s, 'sess1', (mode === 'mismatch' ? '5218888888888' : PHONE) + ':9@s.whatsapp.net');
      const st = await status(s, r.json.provisionId);
      const touched = s.ac.state.calls.filter((c) => ['logout', 'release'].includes(c.op) && /\/sessions\/live1\//.test(c.path));
      if (mode === 'match') {
        assert.equal(st.json.state, 'connected');
        assert.deepEqual(touched.map((c) => c.op), ['release', 'logout']);
      } else {
        assert.equal(st.json.state, mode === 'mismatch' ? 'mismatch' : 'connected');
        assert.equal(touched.length, 0, mode);
        assert.equal(s.ac.state.sessions.get('live1').paired, true);
      }
    } finally { await s.close(); }
  }
});

// ---------- el teléfono escaneado debe ser el escrito ----------

test('número escaneado distinto: se desvincula y se revierte todo', async () => {
  const s = await setup();
  try {
    const r = await s.call('POST', '/provision', { body: BODY });
    assert.equal(r.status, 201);
    connect(s, 'sess1', '5219999999999:1@s.whatsapp.net');
    const st = await status(s, r.json.provisionId);
    assert.equal(st.json.state, 'mismatch');
    assert.equal(st.json.scannedPhone, '5219999999999');
    assert.ok(writes(s.ac).includes('logout'));
    assert.equal(s.cw.state.inboxes.size, 0, 'bandeja nueva borrada');
    assert.equal(s.ac.state.sessions.size, 0, 'sesión nueva borrada');
    assert.equal((await status(s, r.json.provisionId)).json.state, 'mismatch', 'sigue igual al volver a consultar');
  } finally { await s.close(); }
});

test('número escaneado distinto con una sesión recuperada: queda desvinculada pero no se borra', async () => {
  const s = await setup();
  try {
    addSession(s, 'old1', { lastJid: PHONE + ':3@s.whatsapp.net', chatwoot: { account_id: 7, inbox_id: 99 } });
    addOrphan(s, 'old1');
    const r = await s.call('POST', '/provision', { body: { ...BODY, recoverSessionId: 'old1' } });
    connect(s, 'old1', '5219999999999:1@s.whatsapp.net');
    const st = await status(s, r.json.provisionId);
    assert.equal(st.json.state, 'mismatch');
    assert.ok(s.ac.state.sessions.has('old1'));
    assert.ok(!writes(s.ac).includes('deleteSession'));
    assert.ok(writes(s.ac).includes('logout'));
  } finally { await s.close(); }
});

// ---------- mover una bandeja a otro número ----------

test('mover bandeja: al conectar el número nuevo, la sesión vieja de esa bandeja se desenlaza', async () => {
  const s = await setup({ env: { MAX_SESSIONS_PER_ACCOUNT: '5' } });
  try {
    s.cw.state.inboxes.set(50, { name: 'Ventas', channel: { type: 'api', webhook_url: 'https://evo.example.com/chatwoot/webhook/x' } });
    addSession(s, 'old1', { jid: '5219999999999:1@s.whatsapp.net', paired: true, chatwoot: { account_id: 7, inbox_id: 50 } });
    const r = await s.call('POST', '/provision', { body: { ...BODY, inboxName: '', existingInboxId: 50 } });
    assert.equal(r.status, 201);
    assert.ok(!writes(s.ac).includes('release'), 'antes de escanear no se toca la sesión vieja');
    connect(s, 'sess1', PHONE + ':9@s.whatsapp.net');
    assert.equal((await status(s, r.json.provisionId)).json.state, 'connected');
    const rel = s.ac.state.calls.filter((c) => c.op === 'release');
    assert.equal(rel.length, 1);
    assert.match(rel[0].path, /\/sessions\/old1\//);
    assert.equal(s.ac.state.sessions.get('old1').paired, false, 'desvinculada');
    assert.ok(s.ac.state.orphans.some((o) => o.sessionId === 'old1'), 'en limpieza, recuperable');
    await status(s, r.json.provisionId);
    assert.equal(s.ac.state.calls.filter((c) => c.op === 'release').length, 1, 'una sola vez');
  } finally { await s.close(); }
});

test('mover bandeja: si se cancela o el número no coincide, la sesión vieja sigue igual', async () => {
  const s = await setup({ env: { MAX_SESSIONS_PER_ACCOUNT: '5' } });
  try {
    s.cw.state.inboxes.set(50, { name: 'Ventas', channel: { type: 'api', webhook_url: 'https://evo.example.com/chatwoot/webhook/x' } });
    addSession(s, 'old1', { jid: '5219999999999:1@s.whatsapp.net', paired: true, chatwoot: { account_id: 7, inbox_id: 50 } });
    const r = await s.call('POST', '/provision', { body: { ...BODY, inboxName: '', existingInboxId: 50 } });
    connect(s, 'sess1', '5218888888888:1@s.whatsapp.net');
    assert.equal((await status(s, r.json.provisionId)).json.state, 'mismatch');
    assert.ok(!writes(s.ac).includes('release'));
    assert.equal(s.ac.state.sessions.get('old1').paired, true);
  } finally { await s.close(); }
});

// ---------- bandeja API con webhook de CallFull pero sin número enlazado ----------

test('bandeja API con webhook y sesión sin Chatwoot: sale como conectable; la ya enlazada no', async () => {
  const s = await setup({ env: { MAX_SESSIONS_PER_ACCOUNT: '5' } });
  try {
    s.cw.state.inboxes.set(53, { name: 'AstraCalls - 846', channel: { type: 'api', webhook_url: WEBHOOK('sessY') } });
    addSession(s, 'sessY', { jid: '5215500000001:1@s.whatsapp.net', paired: true }); // número conectado, sin config de Chatwoot
    s.cw.state.inboxes.set(54, { name: 'Enlazada', channel: { type: 'api', webhook_url: WEBHOOK('sessZ') } });
    addSession(s, 'sessZ', { chatwoot: { account_id: 7, inbox_id: 54 } });
    s.cw.state.inboxes.set(56, { name: 'Webhook sin sesión', channel: { type: 'api', webhook_url: WEBHOOK('noExiste') } });
    const av = await s.call('GET', '/inbox/available?accountId=7');
    assert.deepEqual(av.json.inboxes.map((i) => i.id).sort(), [53, 56]);
    assert.equal(av.json.inboxes.find((i) => i.id === 53).hadNumber, true);
    // y se puede conectar un número a ella
    const r = await s.call('POST', '/provision', { body: { ...BODY, inboxName: '', existingInboxId: 53 } });
    assert.equal(r.status, 201);
    assert.equal(s.cw.state.inboxes.get(53).channel.webhook_url, WEBHOOK('sess1'));
    // la enlazada sigue rechazada
    const managed = await s.call('POST', '/provision', { body: { ...BODY, phone: '', existingInboxId: 54 } });
    assert.equal(managed.status, 409);
    assert.equal(managed.json.code, 'inbox_already_managed');
  } finally { await s.close(); }
});

// ---------- conexión rota ----------

test('conexión rota: la configuración de la bandeja avisa (problem) solo cuando CallFull reporta errores de entrega', async () => {
  const s = await setup();
  try {
    const r = await s.call('POST', '/provision', { body: { ...BODY, phone: '' } });
    assert.equal(r.status, 201);
    let v = await s.call('GET', '/inbox/settings?accountId=7&inboxId=100');
    assert.equal(v.json.problem, false);
    s.ac.state.sessions.get('sess1').deliveryFailing = true;
    v = await s.call('GET', '/inbox/settings?accountId=7&inboxId=100');
    assert.equal(v.status, 200);
    assert.equal(v.json.problem, true);
  } finally { await s.close(); }
});

test('webhook a una sesión que ya no existe + el número en otra sesión conectada sin Chatwoot: conectable, flujo normal y la vieja se suelta tras el QR', async () => {
  const s = await setup({ env: { MAX_SESSIONS_PER_ACCOUNT: '5' } });
  try {
    s.cw.state.inboxes.set(60, { name: 'Bandeja sin número', channel: { type: 'api', webhook_url: WEBHOOK('gone0000') } });
    addSession(s, 'live0001', { jid: PHONE + ':1@s.whatsapp.net', paired: true });
    const av = await s.call('GET', '/inbox/available?accountId=7');
    assert.deepEqual(av.json.inboxes.map((i) => i.id), [60], 'sale como conectable');
    const r = await s.call('POST', '/provision', { body: { ...BODY, inboxName: '', existingInboxId: 60 } });
    assert.equal(r.status, 201);
    assert.equal(s.cw.state.inboxes.get(60).channel.webhook_url, WEBHOOK('sess1'), 'webhook con la sesión nueva');
    assert.ok(!writes(s.ac).includes('logout'), 'la conectada no se toca antes del QR');
    connect(s, 'sess1', PHONE + ':9@s.whatsapp.net');
    assert.equal((await status(s, r.json.provisionId)).json.state, 'connected');
    assert.ok(s.ac.state.calls.some((c) => c.op === 'logout' && /live0001/.test(c.path)));
  } finally { await s.close(); }
});

test('webhook a una sesión inexistente + el número en una sesión desconectada sin Chatwoot: Recuperar enlaza esa sesión y corrige el webhook', async () => {
  const s = await setup({ env: { MAX_SESSIONS_PER_ACCOUNT: '5' } });
  try {
    s.cw.state.inboxes.set(60, { name: 'Bandeja sin número', channel: { type: 'api', webhook_url: WEBHOOK('gone0000') } });
    addSession(s, 'idle0001', { lastJid: PHONE + ':1@s.whatsapp.net' });
    const body = { ...BODY, inboxName: '', existingInboxId: 60 };
    const first = await s.call('POST', '/provision', { body });
    assert.equal(first.status, 409);
    assert.equal(first.json.code, 'number_exists');
    assert.equal(first.json.sessionId, 'idle0001');
    assert.equal(writes(s.ac).length, 0);
    const r = await s.call('POST', '/provision', { body: { ...body, recoverSessionId: first.json.sessionId } });
    assert.equal(r.status, 201);
    assert.ok(!writes(s.ac).includes('createSession'));
    assert.equal(s.cw.state.inboxes.get(60).channel.webhook_url, WEBHOOK('idle0001'));
    assert.deepEqual(writes(s.ac), ['setChatwoot', 'pair']);
  } finally { await s.close(); }
});
