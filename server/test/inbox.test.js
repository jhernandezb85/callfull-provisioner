'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, DEVISE, USER_TOKEN } = require('./helpers');

const BODY = { accountId: 7, inboxName: 'Ventas', phone: '5215512345678', record: false, method: 'qr' };
const q = (inboxId, accountId = 7) => `?accountId=${accountId}&inboxId=${inboxId}`;

async function provisioned(s, extra = {}) {
  const r = await s.call('POST', '/provision', { body: { ...BODY, ...extra } });
  assert.equal(r.status, 201);
  return { sid: 'sess1', inboxId: 100 };
}

test('aprovisionar con historial y espejo de API los pasa a AstraCalls', async () => {
  const s = await setup();
  try {
    await provisioned(s, { importHistory: true, importHistoryDays: 90, mirrorApi: true });
    const cfg = s.ac.state.calls.find((c) => c.op === 'setChatwoot').body;
    assert.equal(cfg.import_history, true);
    assert.equal(cfg.import_history_days, 90);
    assert.equal(cfg.mirror_api, true);
    // fork de AstraCalls: celular como mensaje que abre la conversación, publicado por
    // el bot de la cuenta, con título en español; checks encendidos
    assert.equal(cfg.device_mode, 'open');
    assert.equal(cfg.device_title, '📱 Enviado desde el celular');
    assert.equal(cfg.device_bot_token, 'BOT-TOKEN-1');
    assert.equal(cfg.read_receipts, true);
    assert.deepEqual(s.cw.state.bots.map((b) => b.name), ['WhatsApp (celular)']);
  } finally { await s.close(); }
});

test('el bot del celular se reutiliza: una sola vez por cuenta', async () => {
  const s = await setup({ env: { MAX_SESSIONS_PER_ACCOUNT: '5' } });
  try {
    await provisioned(s);
    const r = await s.call('POST', '/provision', { body: { ...BODY, inboxName: 'Soporte', deviceMode: 'note' } });
    assert.equal(r.status, 201);
    assert.equal(s.cw.state.bots.length, 1);
    const cfgs = s.ac.state.calls.filter((c) => c.op === 'setChatwoot').map((c) => c.body);
    assert.equal(cfgs[1].device_bot_token, 'BOT-TOKEN-1');
    assert.equal(cfgs[1].device_mode, 'note');
  } finally { await s.close(); }
});

test('si Chatwoot no deja crear el bot, la conexión sigue igual (sin bot)', async () => {
  const s = await setup();
  try {
    s.cw.state.failBots = true;
    await provisioned(s, { deviceMode: 'inventado' });
    const cfg = s.ac.state.calls.find((c) => c.op === 'setChatwoot').body;
    assert.equal(cfg.device_bot_token, undefined);
    assert.equal(cfg.device_mode, 'open', 'opción desconocida → recomendada');
    s.ac.state.sessions.get('sess1').paired = true;
    const r = await s.call('GET', '/inbox/settings' + q(100));
    assert.equal(r.json.deviceBot, false);
    // cuando Chatwoot vuelve a permitirlo, abrir la configuración lo prepara
    s.cw.state.failBots = false;
    const r2 = await s.call('GET', '/inbox/settings' + q(100));
    assert.equal(r2.json.deviceBot, true);
    assert.equal(s.ac.state.sessions.get('sess1').chatwoot.device_bot_token, 'BOT-TOKEN-1');
  } finally { await s.close(); }
});

test('bandeja conectada antes del bot: al abrir la configuración recibe bot y título', async () => {
  const s = await setup();
  try {
    await provisioned(s);
    const sess = s.ac.state.sessions.get('sess1');
    delete sess.chatwoot.device_bot_token; delete sess.chatwoot.device_title; delete sess.chatwoot.device_mode; delete sess.chatwoot.read_receipts;
    const r = await s.call('GET', '/inbox/settings' + q(100));
    assert.equal(r.status, 200);
    assert.equal(r.json.deviceMode, 'open', 'sin el campo = recomendado');
    assert.equal(r.json.readReceipts, true, 'sin el campo = encendido');
    assert.equal(r.json.deviceBot, true);
    assert.equal(sess.chatwoot.device_title, '📱 Enviado desde el celular');
    const n = s.ac.state.calls.filter((c) => c.op === 'setChatwoot').length;
    await s.call('GET', '/inbox/settings' + q(100));
    assert.equal(s.ac.state.calls.filter((c) => c.op === 'setChatwoot').length, n, 'ya preparado: no vuelve a escribir');
  } finally { await s.close(); }
});

test('por defecto: sin historial, sin espejo, días = 30; días no permitidos → 30', async () => {
  const s = await setup();
  try {
    await provisioned(s, { importHistoryDays: 365 });
    const cfg = s.ac.state.calls.find((c) => c.op === 'setChatwoot').body;
    assert.equal(cfg.import_history, false);
    assert.equal(cfg.mirror_api, false);
    assert.equal(cfg.import_history_days, 30);
  } finally { await s.close(); }
});

test('leer y cambiar la configuración de una bandeja conectada', async () => {
  const s = await setup();
  try {
    await provisioned(s);
    s.astracalls._onEvent({ type: 'session-list', sessions: [] }); // sin efecto en el GET
    s.ac.state.sessions.get('sess1').paired = true;
    s.ac.state.sessions.get('sess1').state = 'open';
    s.ac.state.sessions.get('sess1').jid = '5215512345678:3@s.whatsapp.net';

    let r = await s.call('GET', '/inbox/settings' + q(100));
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, {
      managed: true, connected: true, phone: '5215512345678', recording: false,
      mirrorApi: false, groups: false, deviceMode: 'open', deviceBot: true, readReceipts: true, contactDelete: 'note',
      conversationStatus: 'open', archiveSync: 'off', readMessages: false, alwaysOnline: false,
      importHistory: false, importHistoryDays: 30, mcpEndpoint: 'https://calls.example.com/mcp', problem: false,
    });

    // conversaciones nuevas pendientes (Captain), leer automáticamente y siempre en línea
    assert.equal((await s.call('PUT', '/inbox/settings', { body: { accountId: 7, inboxId: 100, conversationStatus: 'resolved' } })).status, 400);
    const conv = await s.call('PUT', '/inbox/settings', { body: { accountId: 7, inboxId: 100, conversationStatus: 'pending', readMessages: true, alwaysOnline: true } });
    assert.equal(conv.status, 200);
    assert.equal(conv.json.conversationStatus, 'pending');
    assert.equal(conv.json.readMessages, true);
    assert.equal(conv.json.alwaysOnline, true);
    const cwCfg = s.ac.state.sessions.get('sess1').chatwoot;
    assert.equal(cwCfg.conversation_status, 'pending');
    assert.equal(cwCfg.read_messages, true);
    assert.equal(cwCfg.always_online, true);

    // archivar en WhatsApp <-> resolver en el CRM
    assert.equal((await s.call('PUT', '/inbox/settings', { body: { accountId: 7, inboxId: 100, archiveSync: 'archive' } })).status, 400);
    const arch = await s.call('PUT', '/inbox/settings', { body: { accountId: 7, inboxId: 100, archiveSync: 'pending' } });
    assert.equal(arch.json.archiveSync, 'pending');
    assert.equal(s.ac.state.sessions.get('sess1').chatwoot.archive_sync, 'pending');

    r = await s.call('PUT', '/inbox/settings', { body: { accountId: 7, inboxId: 100, recording: true, mirrorApi: true, deviceMode: 'keep', readReceipts: false, importHistory: true, importHistoryDays: 7 } });
    assert.equal(r.status, 200);
    assert.equal(r.json.recording, true);
    assert.equal(r.json.mirrorApi, true);
    assert.equal(r.json.deviceMode, 'keep');
    assert.equal((await s.call('PUT', '/inbox/settings', { body: { accountId: 7, inboxId: 100, deviceMode: 'otro' } })).status, 400);
    assert.equal((await s.call('PUT', '/inbox/settings', { body: { accountId: 7, inboxId: 100, contactDelete: 'otro' } })).status, 400);
    const del = await s.call('PUT', '/inbox/settings', { body: { accountId: 7, inboxId: 100, contactDelete: 'delete' } });
    assert.equal(del.json.contactDelete, 'delete');
    assert.equal(s.ac.state.sessions.get('sess1').chatwoot.contact_delete, 'delete');

    assert.equal(r.json.readReceipts, false);
    assert.equal(r.json.importHistory, true);
    assert.equal(r.json.importHistoryDays, 7);

    // el cambio parcial no borra la config ni el token guardado en AstraCalls
    const stored = s.ac.state.sessions.get('sess1').chatwoot;
    assert.equal(stored.account_token, USER_TOKEN);
    assert.equal(stored.inbox_id, 100);
    assert.equal(stored.url, s.cfg.chatwootUrl);
  } finally { await s.close(); }
});

const AD_KEYS = ['ctwa_clid', 'meta_ad_id', 'anuncio_titulo', 'anuncio_descripcion', 'anuncio_enlace', 'anuncio_origen'];
const META = { datasetId: '1449035617173447', wabaId: '2061295954353574', currency: 'PEN', metaToken: 'EAAB' + 'x'.repeat(40) };

test('Anuncios de Meta: se crean todos juntos, sin CAPI, idempotente y solo administradores', async () => {
  const s = await setup({ cwOpts: { users: {
    'admin@example.com': { id: 1, role: 'administrator', accountId: 7, token: USER_TOKEN },
    'agente@example.com': { id: 2, role: 'agent', accountId: 7, token: USER_TOKEN },
  } } });
  try {
    const cw = s.cw.state;
    let r = await s.call('GET', '/account/capi?accountId=7');
    assert.equal(r.status, 200);
    assert.equal(r.json.ads, false);
    assert.equal(r.json.capiReady, false);
    assert.deepEqual(r.json.attributes.map((a) => a.key), [...AD_KEYS, 'monto']);
    // si Chatwoot falla, error claro
    cw.failAttrs = true;
    assert.equal((await s.call('POST', '/account/ads', { body: { accountId: 7 } })).status, 502);
    cw.failAttrs = false;
    r = await s.call('POST', '/account/ads', { body: { accountId: 7 } });
    assert.equal(r.status, 200);
    assert.equal(r.json.ads, true);
    assert.equal(r.json.capiReady, false, 'sin monto, CAPI no está lista');
    assert.deepEqual(cw.attrDefs.map((d) => d.attribute_key), AD_KEYS, 'solo los del anuncio, sin monto');
    assert.ok(cw.attrDefs.every((d) => d.attribute_model === 'conversation_attribute' && d.account_id === 7));
    const desc = cw.attrDefs.find((d) => d.attribute_key === 'anuncio_descripcion');
    assert.equal(desc.attribute_display_type, 'text');
    assert.equal(desc.attribute_display_name, 'Anuncio · Descripción');
    assert.equal(cw.attrDefs.find((d) => d.attribute_key === 'anuncio_enlace').attribute_display_type, 'link');
    await s.call('POST', '/account/ads', { body: { accountId: 7 } });
    assert.equal(cw.attrDefs.length, 6, 'no duplica');
    // "Activar CAPI" crea monto y no repite los del anuncio
    r = await s.call('POST', '/account/capi', { body: { accountId: 7 } });
    assert.equal(r.status, 200);
    assert.equal(r.json.capiReady, true);
    assert.equal(cw.attrDefs.length, 7);
    assert.equal(cw.attrDefs.find((d) => d.attribute_key === 'monto').attribute_display_type, 'number');
    // solo administradores
    const agent = { ...DEVISE, uid: 'agente@example.com' };
    assert.equal((await s.call('GET', '/account/capi?accountId=7', { devise: agent })).status, 403);
    assert.equal((await s.call('POST', '/account/ads', { body: { accountId: 7 }, devise: agent })).status, 403);
    assert.equal((await s.call('POST', '/account/capi', { body: { accountId: 7 }, devise: agent })).status, 403);
    assert.equal((await s.call('GET', '/account/capi?accountId=8')).status, 403, 'otra cuenta');
  } finally { await s.close(); }
});

test('CAPI: "Activar" crea monto y, si faltan, los del anuncio', async () => {
  const s = await setup();
  try {
    const r = await s.call('POST', '/account/capi', { body: { accountId: 7 } });
    assert.equal(r.status, 200);
    assert.equal(r.json.ads, true);
    assert.equal(r.json.capiReady, true);
    assert.equal(s.cw.state.attrDefs.length, 7);
  } finally { await s.close(); }
});

test('ensureAdAttributes: salta los existentes y "ya existe" por carrera cuenta como éxito', async () => {
  const s = await setup();
  try {
    const cw = s.cw.state;
    // la cuenta ya tenía 2 (instalación vieja): solo se crean los que faltan
    for (const k of ['ctwa_clid', 'meta_ad_id']) cw.attrDefs.push({ id: cw.attrDefs.length + 1, account_id: 7, attribute_key: k, attribute_model: 'conversation_attribute' });
    assert.equal(await s.provisioner.ensureAdAttributes(7, USER_TOKEN), true);
    assert.deepEqual(cw.attrDefs.map((d) => d.attribute_key), ['ctwa_clid', 'meta_ad_id', 'anuncio_titulo', 'anuncio_descripcion', 'anuncio_enlace', 'anuncio_origen']);
    // carrera: otro camino crea la clave justo antes y Chatwoot responde 422
    cw.attrDefs.length = 0;
    cw.raceKeys = new Set(['anuncio_titulo']);
    assert.equal(await s.provisioner.ensureAdAttributes(7, USER_TOKEN), true);
    assert.equal(cw.attrDefs.length, 6, 'sin duplicados');
    // un fallo real (500) sí es error y no lanza
    cw.attrDefs.length = 0; cw.raceKeys = null; cw.failAttrs = true;
    assert.equal(await s.provisioner.ensureAdAttributes(7, USER_TOKEN), false);
  } finally { await s.close(); }
});

test('CAPI: conectar con Meta responde 409 si faltan los atributos requeridos', async () => {
  const s = await setup({ capi: true });
  try {
    const cw = s.cw.state;
    let r = await s.call('POST', '/account/capi/meta', { body: { accountId: 7, ...META }, headers: {} });
    assert.equal(r.status, 409);
    assert.match(r.json.error, /Primero activa la API de conversiones/);
    // con los del anuncio pero sin monto: sigue faltando
    await s.call('POST', '/account/ads', { body: { accountId: 7 } });
    r = await s.call('POST', '/account/capi/meta', { body: { accountId: 7, ...META } });
    assert.equal(r.status, 409);
    // con todo: pasa el filtro (y se crea capi_enviado)
    await s.call('POST', '/account/capi', { body: { accountId: 7 } });
    r = await s.call('POST', '/account/capi/meta', { body: { accountId: 7, ...META } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.ok(cw.attrDefs.some((d) => d.attribute_key === 'capi_enviado'));
  } finally { await s.close(); }
});

const attrKeys = (s) => s.cw.state.attrDefs.map((d) => d.attribute_key);
const addDefs = (s, keys) => { const cw = s.cw.state; for (const k of keys) cw.attrDefs.push({ id: cw.attrDefs.length + 1 + 1000 * cw.attrDefs.length, account_id: 7, attribute_key: k, attribute_model: 'conversation_attribute' }); };

test('capiStatus con CAPI viejo (faltan 3 del anuncio): los crea y devuelve ads true', async () => {
  const s = await setup();
  try {
    addDefs(s, ['ctwa_clid', 'meta_ad_id', 'anuncio_titulo', 'monto']);
    const r = await s.call('GET', '/account/capi?accountId=7');
    assert.equal(r.status, 200);
    assert.equal(r.json.capiReady, true);
    assert.equal(r.json.ads, true);
    assert.deepEqual(attrKeys(s).sort(), [...AD_KEYS, 'monto'].sort());
  } finally { await s.close(); }
});

test('capiStatus con CAPI viejo: si crear los atributos falla, devuelve la vista sin romper', async () => {
  const s = await setup();
  try {
    addDefs(s, ['ctwa_clid', 'meta_ad_id', 'anuncio_titulo', 'monto']);
    s.provisioner.ensureAdAttributes = async () => false;
    const r = await s.call('GET', '/account/capi?accountId=7');
    assert.equal(r.status, 200);
    assert.equal(r.json.capiReady, true);
    assert.equal(r.json.ads, false);
    assert.equal(attrKeys(s).length, 4);
  } finally { await s.close(); }
});

const LABELS = ['leadsubmitted', 'qualifiedlead', 'purchase'];
const labelTitles = (s) => (s.cw.state.labels || []).map((l) => l.title);

test('ensureLabels: crea las que faltan y salta las existentes', async () => {
  const s = await setup();
  try {
    const cw = s.cw.state;
    cw.labels = [{ id: 50, account_id: 7, title: 'Purchase', description: 'la del equipo', color: '#000000' }];
    const defs = LABELS.map((title) => ({ title, description: 'd ' + title, color: '#112233' }));
    assert.equal(await s.provisioner.cw.ensureLabels(7, USER_TOKEN, defs), true);
    assert.deepEqual(labelTitles(s).sort(), ['Purchase', 'leadsubmitted', 'qualifiedlead'].sort());
    assert.equal(cw.labels[0].description, 'la del equipo', 'la existente no se toca');
    const lead = cw.labels.find((l) => l.title === 'leadsubmitted');
    assert.equal(lead.show_on_sidebar, true);
    assert.equal(lead.description, 'd leadsubmitted');
    assert.equal(await s.provisioner.cw.ensureLabels(7, USER_TOKEN, defs), true);
    assert.equal(cw.labels.length, 3, 'idempotente');
    cw.failLabels = true;
    assert.equal(await s.provisioner.cw.ensureLabels(7, USER_TOKEN, [{ title: 'otra', description: '', color: '#fff' }]), false);
  } finally { await s.close(); }
});

test('CAPI: "Activar" crea también las tres etiquetas de eventos; si falla, error y repetir lo completa', async () => {
  const s = await setup();
  try {
    const cw = s.cw.state;
    cw.failLabels = true;
    let r = await s.call('POST', '/account/capi', { body: { accountId: 7 } });
    assert.equal(r.status, 502);
    assert.match(r.json.error, /etiquetas/);
    cw.failLabels = false;
    r = await s.call('POST', '/account/capi', { body: { accountId: 7 } });
    assert.equal(r.status, 200);
    assert.deepEqual(labelTitles(s), LABELS);
    assert.deepEqual(r.json.events.map((e) => e.label), LABELS);
    assert.match(r.json.events[2].description, /venta cerrada/);
    await s.call('POST', '/account/capi', { body: { accountId: 7 } });
    assert.equal(cw.labels.length, 3, 'no duplica');
  } finally { await s.close(); }
});

test('capiStatus con CAPI activo de antes: completa las etiquetas; si falla, devuelve la vista; sin CAPI no crea nada', async () => {
  const s = await setup();
  try {
    let r = await s.call('GET', '/account/capi?accountId=7');
    assert.equal(r.json.capiReady, false);
    assert.deepEqual(labelTitles(s), [], 'sin CAPI no se crean etiquetas');
    addDefs(s, [...AD_KEYS, 'monto']);
    s.cw.state.labels = [{ id: 1, account_id: 7, title: 'leadsubmitted' }];
    r = await s.call('GET', '/account/capi?accountId=7');
    assert.equal(r.status, 200);
    assert.equal(r.json.capiReady, true);
    assert.deepEqual(labelTitles(s).sort(), [...LABELS].sort());
    // falla al crear: la tarjeta no se rompe
    s.cw.state.labels = [];
    s.cw.state.failLabels = true;
    r = await s.call('GET', '/account/capi?accountId=7');
    assert.equal(r.status, 200);
    assert.equal(r.json.capiReady, true);
  } finally { await s.close(); }
});

test('Desactivar CAPI no borra las etiquetas de eventos', async () => {
  const s = await setup({ capi: true });
  try {
    await s.call('POST', '/account/capi', { body: { accountId: 7 } });
    await s.call('POST', '/account/capi/meta', { body: { accountId: 7, ...META } });
    const r = await s.call('POST', '/account/capi/off', { body: { accountId: 7 } });
    assert.equal(r.status, 200);
    assert.deepEqual(labelTitles(s), LABELS);
  } finally { await s.close(); }
});

test('Desactivar CAPI: borra conexión, webhook, monto y capi_enviado; no toca el anuncio; idempotente', async () => {
  const s = await setup({ capi: true });
  try {
    const cw = s.cw.state;
    await s.call('POST', '/account/capi', { body: { accountId: 7 } });
    let r = await s.call('POST', '/account/capi/meta', { body: { accountId: 7, ...META } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.ok(s.provisioner.capiStore.get(7));
    assert.equal(cw.webhooks.length, 1);
    assert.ok(cw.webhooks[0].url.includes('/capi/hook/7/'));
    cw.webhooks.push({ id: 9999, url: 'https://otro.example.com/hook' }); // ajeno: no se toca

    r = await s.call('POST', '/account/capi/off', { body: { accountId: 7 } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.capiReady, false);
    assert.equal(r.json.ads, true, 'los atributos del anuncio no se tocan');
    assert.equal(r.json.meta.config, null);
    assert.equal(s.provisioner.capiStore.get(7), null);
    assert.deepEqual(attrKeys(s), AD_KEYS);
    assert.deepEqual(cw.webhooks.map((w) => w.id), [9999]);

    // segunda vez: sin errores
    r = await s.call('POST', '/account/capi/off', { body: { accountId: 7 } });
    assert.equal(r.status, 200);
    assert.equal(r.json.capiReady, false);
    assert.deepEqual(attrKeys(s), AD_KEYS);
  } finally { await s.close(); }
});

test('Desactivar CAPI: falla parcial → error, y repetir termina el trabajo', async () => {
  const s = await setup({ capi: true });
  try {
    const cw = s.cw.state;
    await s.call('POST', '/account/capi', { body: { accountId: 7 } });
    await s.call('POST', '/account/capi/meta', { body: { accountId: 7, ...META } });
    // el webhook no se puede borrar
    cw.failHookDelete = true;
    let r = await s.call('POST', '/account/capi/off', { body: { accountId: 7 } });
    assert.equal(r.status, 502);
    assert.match(r.json.error, /desactivar/);
    assert.equal((await s.call('GET', '/account/capi?accountId=7')).json.capiReady, true, 'sigue marcada');
    cw.failHookDelete = false;
    // los atributos no se pueden borrar
    cw.failAttrDelete = new Set(['capi_enviado']);
    r = await s.call('POST', '/account/capi/off', { body: { accountId: 7 } });
    assert.equal(r.status, 502);
    assert.equal(cw.webhooks.length, 0);
    cw.failAttrDelete = null;
    r = await s.call('POST', '/account/capi/off', { body: { accountId: 7 } });
    assert.equal(r.status, 200);
    assert.equal(r.json.capiReady, false);
    assert.deepEqual(attrKeys(s), AD_KEYS);
  } finally { await s.close(); }
});

test('Desactivar anuncios: 409 con CAPI activo; con CAPI apagado borra las 6; idempotente', async () => {
  const s = await setup();
  try {
    await s.call('POST', '/account/capi', { body: { accountId: 7 } });
    let r = await s.call('POST', '/account/ads/off', { body: { accountId: 7 } });
    assert.equal(r.status, 409);
    assert.match(r.json.error, /necesita los anuncios activos/);
    assert.equal(attrKeys(s).length, 7);
    await s.call('POST', '/account/capi/off', { body: { accountId: 7 } });
    r = await s.call('POST', '/account/ads/off', { body: { accountId: 7 } });
    assert.equal(r.status, 200);
    assert.equal(r.json.ads, false);
    assert.deepEqual(attrKeys(s), []);
    r = await s.call('POST', '/account/ads/off', { body: { accountId: 7 } });
    assert.equal(r.status, 200);
    // falla de Chatwoot → 502
    await s.call('POST', '/account/ads', { body: { accountId: 7 } });
    s.cw.state.failAttrDelete = new Set(['anuncio_origen']);
    assert.equal((await s.call('POST', '/account/ads/off', { body: { accountId: 7 } })).status, 502);
  } finally { await s.close(); }
});

test('deleteConversationAttributes: borra por clave y salta las que no existen', async () => {
  const s = await setup();
  try {
    addDefs(s, ['ctwa_clid', 'monto', 'otra']);
    assert.equal(await s.provisioner.cw.deleteConversationAttributes(7, USER_TOKEN, ['monto', 'no_existe', 'capi_enviado']), true);
    assert.deepEqual(attrKeys(s), ['ctwa_clid', 'otra']);
    s.cw.state.failAttrs = true;
    assert.equal(await s.provisioner.cw.deleteConversationAttributes(7, USER_TOKEN, ['otra']), false);
  } finally { await s.close(); }
});

test('bandeja que no es de AstraCalls → 404 claro', async () => {
  const s = await setup();
  try {
    await provisioned(s);
    s.cw.state.inboxes.set(555, { name: 'Web', channel: { type: 'api', webhook_url: 'https://otro.example.com/hook' } });
    const r = await s.call('GET', '/inbox/settings' + q(555));
    assert.equal(r.status, 404);
    assert.match(r.json.error, /no está conectada/);
    assert.equal((await s.call('GET', '/inbox/settings' + q(999))).status, 404); // inexistente
  } finally { await s.close(); }
});

test('seguridad: una bandeja que apunta a la sesión de OTRA cuenta/bandeja no da acceso', async () => {
  const s = await setup();
  try {
    await provisioned(s); // sess1 ↔ cuenta 7, bandeja 100
    // otro admin crea su propia bandeja API y pone el webhook de sess1 a mano
    s.cw.state.inboxes.set(777, { name: 'Ataque', channel: { type: 'api', webhook_url: 'https://calls.example.com/api/sessions/sess1/chatwoot/webhook' } });
    for (const [method, path, body] of [
      ['GET', '/inbox/settings' + q(777)],
      ['PUT', '/inbox/settings', { accountId: 7, inboxId: 777, recording: true }],
      ['GET', '/inbox/mcp-keys' + q(777)],
      ['POST', '/inbox/mcp-keys', { accountId: 7, inboxId: 777, name: 'x' }],
    ]) {
      const r = await s.call(method, path, { body });
      assert.equal(r.status, 404, `${method} ${path}`);
    }
    assert.equal(s.ac.state.sessions.get('sess1').recording, undefined, 'no se tocó la grabación');
    assert.equal((s.ac.state.sessions.get('sess1').mcp || []).length, 0, 'no se creó ninguna llave');
    // y el webhook con ruta extraña tampoco
    s.cw.state.inboxes.set(778, { name: 'X', channel: { type: 'api', webhook_url: 'https://calls.example.com/api/sessions/sess1/../x/chatwoot/webhook' } });
    assert.equal((await s.call('GET', '/inbox/settings' + q(778))).status, 404);
  } finally { await s.close(); }
});

test('seguridad: solo administradores de la cuenta', async () => {
  const s = await setup({ cwOpts: { users: {
    'admin@example.com': { id: 1, role: 'administrator', accountId: 7, token: USER_TOKEN },
    'agente@example.com': { id: 2, role: 'agent', accountId: 7, token: USER_TOKEN },
  } } });
  try {
    await provisioned(s);
    const agent = { ...DEVISE, uid: 'agente@example.com' };
    assert.equal((await s.call('GET', '/inbox/settings' + q(100), { devise: agent })).status, 403);
    assert.equal((await s.call('POST', '/inbox/mcp-keys', { body: { accountId: 7, inboxId: 100, name: 'x' }, devise: agent })).status, 403);
    assert.equal((await s.call('GET', '/inbox/settings' + q(100), { devise: null })).status, 401);
    assert.equal((await s.call('GET', '/inbox/settings' + q(100, 8))).status, 403, 'otra cuenta');
  } finally { await s.close(); }
});

test('llaves MCP: una sola por bandeja y sin revocar desde Chatwoot', async () => {
  const s = await setup();
  try {
    await provisioned(s);
    const c = await s.call('POST', '/inbox/mcp-keys', { body: { accountId: 7, inboxId: 100, name: 'Bot' } });
    assert.equal(c.status, 201);
    const again = await s.call('POST', '/inbox/mcp-keys', { body: { accountId: 7, inboxId: 100, name: 'Otro' } });
    assert.equal(again.status, 409);
    assert.match(again.json.error, /ya tiene su llave/);
    assert.equal(s.ac.state.sessions.get('sess1').mcp.length, 1);
    const l = await s.call('GET', '/inbox/mcp-keys' + q(100));
    assert.equal(l.json.max, 1);
    // no existe ruta para revocar
    assert.equal((await s.call('DELETE', `/inbox/mcp-keys/${c.json.key.id}` + q(100))).status, 404);
    assert.equal(s.ac.state.sessions.get('sess1').mcp.length, 1, 'la llave sigue');
    assert.ok(!s.ac.state.calls.some((x) => x.op === 'deleteMcp'));
  } finally { await s.close(); }
});

test('MCP_KEYS_PER_INBOX permite más de una llave', async () => {
  const s = await setup({ env: { MCP_KEYS_PER_INBOX: '2' } });
  try {
    await provisioned(s);
    assert.equal((await s.call('POST', '/inbox/mcp-keys', { body: { accountId: 7, inboxId: 100, name: 'a' } })).status, 201);
    assert.equal((await s.call('POST', '/inbox/mcp-keys', { body: { accountId: 7, inboxId: 100, name: 'b' } })).status, 201);
    assert.equal((await s.call('POST', '/inbox/mcp-keys', { body: { accountId: 7, inboxId: 100, name: 'c' } })).status, 409);
  } finally { await s.close(); }
});

test('la página del aviso de uso responsable se sirve como HTML con CSP', async () => {
  const s = await setup();
  try {
    const r = await s.call('GET', '/aviso-ia', { devise: null, origin: null });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /text\/html/);
    assert.match(r.headers.get('content-security-policy'), /default-src 'none'/);
    const js = await s.call('GET', '/connector.js', { devise: null, origin: null });
    assert.match(js.headers.get('content-type'), /javascript/);
    assert.equal(js.headers.get('cache-control'), 'no-cache');
  } finally { await s.close(); }
});

test('llaves MCP: crear (secreto una sola vez) y listar sin secreto', async () => {
  const s = await setup();
  try {
    await provisioned(s);
    const c = await s.call('POST', '/inbox/mcp-keys', { body: { accountId: 7, inboxId: 100, name: ' <b>Mi bot</b> ', readOnly: true } });
    assert.equal(c.status, 201);
    assert.match(c.json.secret, /^acmcp_/);
    assert.equal(c.json.url, 'https://calls.example.com/mcp/' + c.json.secret);
    assert.equal(c.json.endpoint, 'https://calls.example.com/mcp');
    assert.equal(c.json.key.name, 'bMi bot/b');
    assert.equal(c.json.key.readOnly, true);
    assert.equal(c.headers.get('cache-control'), 'no-store');

    const l = await s.call('GET', '/inbox/mcp-keys' + q(100));
    assert.equal(l.status, 200);
    assert.equal(l.json.keys.length, 1);
    assert.ok(!JSON.stringify(l.json).includes(c.json.secret), 'la lista nunca trae el secreto');

    // el secreto nunca aparece en los logs
    assert.ok(!JSON.stringify(s.logs).includes(c.json.secret));
  } finally { await s.close(); }
});

test('CORS permite PUT desde Chatwoot', async () => {
  const s = await setup();
  try {
    const pre = await s.call('OPTIONS', '/inbox/settings');
    assert.equal(pre.status, 204);
    assert.match(pre.headers.get('access-control-allow-methods'), /PUT/);
  } finally { await s.close(); }
});
