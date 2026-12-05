'use strict';

// T28: casilla "Sincronizar grupos" y conservar las opciones al recuperar, reconectar y mover de bandeja.

const test = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./helpers');

const PHONE = '5215512345678';
const BODY = { accountId: 7, inboxName: 'Ventas', phone: PHONE, record: false, method: 'qr' };
const cfgOf = (s, sid) => s.ac.state.sessions.get(sid).chatwoot;

function addSession(s, sid, chatwoot, extra = {}) {
  s.ac.state.sessions.set(sid, { name: 'Viejo', jid: '', lastJid: PHONE + ':3@s.whatsapp.net', paired: false, state: 'logged_out', ...extra, ...(chatwoot ? { chatwoot: { url: s.cfg.chatwootUrl, ...chatwoot } } : {}) });
}
function addOrphan(s, sid) {
  const x = s.ac.state.sessions.get(sid);
  s.ac.state.orphans.push({ sessionId: sid, name: x.name, phone: PHONE, chatwootUrl: s.cfg.chatwootUrl, accountId: 7, orphanSince: Date.now() - 1000, purgeAt: Date.now() + 3600000 });
}

test('la casilla guarda groups true y false desde la tarjeta (PUT /inbox/settings)', async () => {
  const s = await setup();
  try {
    assert.equal((await s.call('POST', '/provision', { body: { ...BODY, groups: false } })).status, 201);
    let r = await s.call('GET', '/inbox/settings?accountId=7&inboxId=100');
    assert.equal(r.json.groups, false);
    r = await s.call('PUT', '/inbox/settings', { body: { accountId: 7, inboxId: 100, groups: true } });
    assert.equal(r.json.groups, true);
    assert.equal(cfgOf(s, 'sess1').groups, true);
    r = await s.call('PUT', '/inbox/settings', { body: { accountId: 7, inboxId: 100, groups: false } });
    assert.equal(r.json.groups, false);
    assert.equal(cfgOf(s, 'sess1').groups, false);
  } finally { await s.close(); }
});

test('al conectar, groups llega según la casilla', async () => {
  const s = await setup({ env: { MAX_SESSIONS_PER_ACCOUNT: '5' } });
  try {
    await s.call('POST', '/provision', { body: { ...BODY, groups: true } });
    assert.equal(cfgOf(s, 'sess1').groups, true);
    await s.call('POST', '/provision', { body: { ...BODY, phone: '', groups: false } });
    assert.equal(cfgOf(s, 'sess2').groups, false);
  } finally { await s.close(); }
});

test('recuperar una sesión con groups y sign_msg los conserva aunque el formulario diga otra cosa', async () => {
  const s = await setup();
  try {
    addSession(s, 'old1', { account_id: 7, inbox_id: 99, groups: true, channels: true, groups_skip_incoming: true, sign_msg: true, mirror_api: true, device_mode: 'note', read_receipts: false });
    addOrphan(s, 'old1');
    const r = await s.call('POST', '/provision', { body: { ...BODY, recoverSessionId: 'old1', groups: false, mirrorApi: false, deviceMode: 'open' } });
    assert.equal(r.status, 201);
    const c = cfgOf(s, 'old1');
    assert.equal(c.groups, true);
    assert.equal(c.channels, true);
    assert.equal(c.groups_skip_incoming, true);
    assert.equal(c.sign_msg, true);
    assert.equal(c.mirror_api, true);
    assert.equal(c.device_mode, 'note');
    assert.equal(c.read_receipts, false);
    assert.equal(c.inbox_id, 100, 'solo cambia el enlace: bandeja nueva');
    assert.equal(c.inbox_identifier, 'ident-100');
    assert.equal(c.account_id, 7);
  } finally { await s.close(); }
});

test('recuperar una sesión sin config usa los valores del formulario', async () => {
  const s = await setup();
  try {
    // como el 846: la config se borró (sesión protegida desenlazada)
    addSession(s, 'old1', null);
    s.ac.state.orphans.push({ sessionId: 'old1', name: 'Viejo', phone: PHONE, chatwootUrl: s.cfg.chatwootUrl, accountId: 7, orphanSince: Date.now() - 1000, purgeAt: Date.now() + 3600000 });
    const r = await s.call('POST', '/provision', { body: { ...BODY, recoverSessionId: 'old1', groups: true, mirrorApi: true } });
    assert.equal(r.status, 201);
    const c = cfgOf(s, 'old1');
    assert.equal(c.groups, true);
    assert.equal(c.mirror_api, true);
  } finally { await s.close(); }
});

test('mover bandeja a otro número: la sesión nueva hereda las opciones de la que la usaba', async () => {
  const s = await setup({ env: { MAX_SESSIONS_PER_ACCOUNT: '5' } });
  try {
    s.cw.state.inboxes.set(50, { name: 'Ventas', channel: { type: 'api', webhook_url: 'https://evo.example.com/chatwoot/webhook/x' } });
    addSession(s, 'old1', { account_id: 7, inbox_id: 50, groups: true, sign_msg: true, groups_skip_incoming: true }, { jid: '5219999999999:1@s.whatsapp.net', paired: true, state: 'open' });
    const r = await s.call('POST', '/provision', { body: { ...BODY, inboxName: '', existingInboxId: 50, groups: false } });
    assert.equal(r.status, 201);
    const c = cfgOf(s, 'sess1');
    assert.equal(c.groups, true);
    assert.equal(c.sign_msg, true);
    assert.equal(c.groups_skip_incoming, true);
    assert.equal(c.inbox_id, 50);
  } finally { await s.close(); }
});

test('reconectar no toca la config de Chatwoot de la sesión', async () => {
  const s = await setup();
  try {
    await s.call('POST', '/provision', { body: { ...BODY, groups: true } });
    await s.call('PUT', '/inbox/settings', { body: { accountId: 7, inboxId: 100, mirrorApi: true } });
    s.ac.state.sessions.get('sess1').chatwoot.sign_msg = true;
    s.ac.state.calls.length = 0;
    const r = await s.call('POST', '/inbox/reconnect', { body: { accountId: 7, inboxId: 100, method: 'qr' } });
    assert.equal(r.status, 201);
    assert.ok(!s.ac.state.calls.some((c) => c.op === 'setChatwoot'));
    const c = cfgOf(s, 'sess1');
    assert.equal(c.groups, true);
    assert.equal(c.sign_msg, true);
  } finally { await s.close(); }
});
