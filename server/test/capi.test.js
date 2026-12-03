'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CapiStore, CapiSender, cleanCapiFields, parseAmount, sentEvents } = require('../src/capi');

const silent = { info() {}, warn() {}, error() {} };

function tmpStore(secret = 's3cr3t') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capi-'));
  return new CapiStore({ file: path.join(dir, 'capi.json'), secret });
}

const FIELDS = { datasetId: '1449035617173447', wabaId: '2061295954353574', currency: 'PEN', metaToken: 'EAAB' + 'x'.repeat(40), testEventCode: '' };

test('store: token cifrado en disco, vista sin secretos, token vacío conserva el anterior', () => {
  const st = tmpStore();
  st.set(1, { ...FIELDS, cwToken: 'cw-token' });
  const raw = fs.readFileSync(st.file, 'utf8');
  assert.ok(!raw.includes(FIELDS.metaToken) && !raw.includes('cw-token'), 'tokens no deben quedar en texto plano');
  assert.equal(st.get(1).metaToken, FIELDS.metaToken);
  const v = st.view(1);
  assert.equal(v.metaToken, undefined);
  assert.equal(v.hookSecret, undefined);
  assert.equal(v.tokenHint, '…' + FIELDS.metaToken.slice(-4));
  const secret = st.get(1).hookSecret;
  st.set(1, { ...FIELDS, metaToken: '', currency: 'USD' });
  assert.equal(st.get(1).metaToken, FIELDS.metaToken);
  assert.equal(st.get(1).hookSecret, secret, 'el secreto del webhook no cambia al guardar');
  // otra llave no descifra
  const other = new CapiStore({ file: st.file, secret: 'otra' });
  assert.equal(other.get(1).metaToken, '');
});

test('cleanCapiFields valida', () => {
  assert.ok(cleanCapiFields({ ...FIELDS, datasetId: 'abc' }, { hasToken: false }).error);
  assert.ok(cleanCapiFields({ ...FIELDS, metaToken: '' }, { hasToken: false }).error);
  assert.ok(!cleanCapiFields({ ...FIELDS, metaToken: '' }, { hasToken: true }).error);
  const ok = cleanCapiFields({ ...FIELDS, currency: 'pen', saleLabel: 'Venta' }, { hasToken: false });
  assert.equal(ok.fields.currency, 'PEN');
  assert.equal('saleLabel' in ok.fields, false, 'la etiqueta de venta ya no se configura');
});

test('parseAmount', () => {
  assert.equal(parseAmount(2500), 2500);
  assert.equal(parseAmount('2,500.50'), 2500.5);
  assert.equal(parseAmount('S/ 2500'), 2500);
  assert.equal(parseAmount('12,5'), 12.5);
  assert.equal(parseAmount(''), 0);
  assert.equal(parseAmount(-3), 0);
});

function setup({ metaOk = true } = {}) {
  const st = tmpStore();
  const rec = st.set(1, { ...FIELDS, cwToken: 'cw-token' });
  const sent = [];
  const notes = [];
  const marks = [];
  const live = {};
  const fetch = async (url, opts) => {
    sent.push({ url, body: JSON.parse(opts.body), auth: opts.headers.Authorization });
    return { ok: metaOk, json: async () => (metaOk ? { events_received: 1 } : { error: { message: 'Invalid token' } }) };
  };
  const cw = {
    postPrivateNote: async (...a) => { notes.push(a); return true; },
    // como el cliente real: `add` puede ser función de los atributos vigentes (`live`, por defecto los del webhook)
    mergeConversationAttributes: async (acct, tok, conv, cur, add) => {
      const base = live.attrs || cur;
      const extra = typeof add === 'function' ? add(base) : add;
      marks.push([acct, tok, conv, cur, extra]);
      return true;
    },
  };
  const sender = new CapiSender({ store: st, cw, log: silent, fetch, now: () => Date.UTC(2026, 10, 24, 18, 0, 0) });
  return { sender, rec, sent, notes, marks, live };
}

const hook = (over = {}) => ({
  event: 'conversation_updated', id: 39077, account: { id: 1 }, labels: ['purchase', '912242314'],
  custom_attributes: { ctwa_clid: 'Afj64HAH', meta_ad_id: '120236943712430669', monto: '2500' }, ...over,
});

test('store: la etiqueta de venta vieja se conserva al guardar y no sale en la vista', () => {
  const st = tmpStore();
  st.set(1, { ...FIELDS, cwToken: 'cw-token' });
  st.data['1'].saleLabel = 'venta';
  st.set(1, { ...FIELDS, metaToken: '', currency: 'USD' });
  assert.equal(st.get(1).saleLabel, 'venta');
  assert.equal(st.view(1).saleLabel, undefined);
});

test('purchase: envía una vez y marca capi_enviado con el nombre del evento', async () => {
  const { sender, rec, sent, marks } = setup();
  assert.equal(await sender.handle(1, rec.hookSecret, hook()), 'sent');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.data.length, 1);
  const ev = sent[0].body.data[0];
  assert.equal(ev.event_name, 'Purchase');
  assert.equal(ev.event_id, 'cw-1-39077-purchase');
  assert.equal(ev.event_time, Math.floor(Date.UTC(2026, 10, 24, 18, 0, 0) / 1000));
  assert.equal(ev.action_source, 'business_messaging');
  assert.equal(ev.messaging_channel, 'whatsapp');
  assert.deepEqual(ev.user_data, { whatsapp_business_account_id: FIELDS.wabaId, ctwa_clid: 'Afj64HAH' });
  assert.deepEqual(ev.custom_data, { currency: 'PEN', value: 2500 });
  assert.ok(sent[0].url.endsWith(`/${FIELDS.datasetId}/events`));
  assert.ok(!sent[0].url.includes('access_token'), 'el token no va en la URL');
  assert.equal(marks[0][4].capi_enviado, 'Purchase · 24/11/2026 · 2500 PEN');
  // webhook repetido con atributos viejos (antes de la marca): no reenvía
  assert.equal(await sender.handle(1, rec.hookSecret, hook()), 'skip:already_sent');
  assert.equal(sent.length, 1);
});

test('leadsubmitted y qualifiedlead: cada etiqueta sola, sin monto ni value', async () => {
  const { sender, rec, sent, marks } = setup();
  const attrs = { ctwa_clid: 'Afj64HAH' };
  assert.equal(await sender.handle(1, rec.hookSecret, hook({ labels: ['leadsubmitted'], custom_attributes: attrs })), 'sent');
  assert.equal(sent[0].body.data.length, 1);
  assert.equal(sent[0].body.data[0].event_name, 'LeadSubmitted');
  assert.equal(sent[0].body.data[0].event_id, 'cw-1-39077-leadsubmitted');
  assert.equal(sent[0].body.data[0].custom_data, undefined);
  assert.equal(marks[0][4].capi_enviado, 'LeadSubmitted · 24/11/2026');
  assert.equal(await sender.handle(1, rec.hookSecret, hook({ id: 2, labels: ['qualifiedlead'], custom_attributes: attrs })), 'sent');
  assert.equal(sent[1].body.data[0].event_name, 'QualifiedLead');
  assert.equal(sent[1].body.data[0].event_id, 'cw-1-2-qualifiedlead');
  assert.equal(marks[1][4].capi_enviado, 'QualifiedLead · 24/11/2026');
});

test('las tres etiquetas juntas salen en una sola petición', async () => {
  const { sender, rec, sent, marks } = setup();
  const labels = ['leadsubmitted', 'qualifiedlead', 'purchase'];
  assert.equal(await sender.handle(1, rec.hookSecret, hook({ labels })), 'sent');
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].body.data.map((e) => e.event_name), ['LeadSubmitted', 'QualifiedLead', 'Purchase']);
  assert.equal(marks[0][4].capi_enviado, 'LeadSubmitted · 24/11/2026\nQualifiedLead · 24/11/2026\nPurchase · 24/11/2026 · 2500 PEN');
});

test('purchase sin monto: sale el resto, nota única, y el evento no se marca', async () => {
  const { sender, rec, sent, notes, marks } = setup();
  const labels = ['qualifiedlead', 'purchase'];
  const attrs = { ctwa_clid: 'x' };
  assert.equal(await sender.handle(1, rec.hookSecret, hook({ labels, custom_attributes: attrs })), 'sent');
  assert.deepEqual(sent[0].body.data.map((e) => e.event_name), ['QualifiedLead']);
  assert.match(notes[0][3], /Falta el monto: llénalo y vuelve a poner la etiqueta purchase\./);
  assert.equal(marks[0][4].capi_enviado, 'QualifiedLead · 24/11/2026');
  // otro cambio de la conversación (QualifiedLead ya enviado): no repite la nota
  const again = hook({ labels, custom_attributes: { ...attrs, capi_enviado: 'QualifiedLead · 24/11/2026' } });
  assert.equal(await sender.handle(1, rec.hookSecret, again), 'skip:no_amount');
  assert.equal(notes.length, 1);
  // con el monto lleno, el siguiente cambio ya manda Purchase y conserva la línea anterior
  const filled = hook({ labels, custom_attributes: { ...attrs, monto: 900, capi_enviado: 'QualifiedLead · 24/11/2026' } });
  assert.equal(await sender.handle(1, rec.hookSecret, filled), 'sent');
  assert.deepEqual(sent[1].body.data.map((e) => e.event_name), ['Purchase']);
  assert.equal(marks[1][4].capi_enviado, 'QualifiedLead · 24/11/2026\nPurchase · 24/11/2026 · 900 PEN');
});

test('webhook atrasado: capi_enviado se arma sobre el valor actual y no pierde líneas', async () => {
  const { sender, rec, sent, marks, live } = setup();
  // la conversación real ya tiene QualifiedLead; el webhook trae atributos de antes
  live.attrs = { ctwa_clid: 'x', monto: 10, capi_enviado: 'QualifiedLead · 24/11/2026' };
  const stale = hook({ labels: ['qualifiedlead', 'purchase'], custom_attributes: { ctwa_clid: 'x', monto: 10 } });
  assert.equal(await sender.handle(1, rec.hookSecret, stale), 'sent');
  assert.deepEqual(sent[0].body.data.map((e) => e.event_name), ['QualifiedLead', 'Purchase']);
  // el valor actual ya tenía QualifiedLead: solo se agrega Purchase, sin duplicar
  assert.equal(marks[0][4].capi_enviado, 'QualifiedLead · 24/11/2026\nPurchase · 24/11/2026 · 10 PEN');
});

test('evento ya enviado no se repite; los otros sí', async () => {
  const { sender, rec, sent } = setup();
  const sentLog = 'LeadSubmitted · 20/11/2026';
  const h = hook({ labels: ['leadsubmitted', 'purchase'], custom_attributes: { ctwa_clid: 'x', monto: 10, capi_enviado: sentLog } });
  assert.equal(await sender.handle(1, rec.hookSecret, h), 'sent');
  assert.deepEqual(sent[0].body.data.map((e) => e.event_name), ['Purchase']);
  const all = hook({ labels: ['leadsubmitted'], custom_attributes: { ctwa_clid: 'x', capi_enviado: sentLog } });
  assert.equal(await sender.handle(1, rec.hookSecret, all), 'skip:already_sent');
  assert.equal(sent.length, 1);
});

test('valor viejo de capi_enviado (sin nombre de evento) = Purchase ya enviado', async () => {
  const { sender, rec, sent, marks } = setup();
  assert.deepEqual([...sentEvents('03/12/2026 · 500 PEN')], ['Purchase']);
  assert.deepEqual([...sentEvents('')], []);
  assert.deepEqual([...sentEvents('purchase · 03/12/2026 · 5 PEN\nleadsubmitted · 01/12/2026')].sort(), ['LeadSubmitted', 'Purchase']);
  const old = { ctwa_clid: 'x', monto: 10, capi_enviado: '03/12/2026 · 500 PEN' };
  assert.equal(await sender.handle(1, rec.hookSecret, hook({ custom_attributes: old })), 'skip:already_sent');
  // con una etiqueta temprana nueva: sale esa y la línea vieja se conserva
  assert.equal(await sender.handle(1, rec.hookSecret, hook({ labels: ['purchase', 'qualifiedlead'], custom_attributes: old })), 'sent');
  assert.deepEqual(sent[0].body.data.map((e) => e.event_name), ['QualifiedLead']);
  assert.equal(marks[0][4].capi_enviado, '03/12/2026 · 500 PEN\nQualifiedLead · 24/11/2026');
});

test('cuenta con saleLabel viejo "venta": también cuenta como Purchase', async () => {
  const { sender, rec, sent, marks } = setup();
  sender.store.data['1'].saleLabel = 'venta';
  assert.equal(await sender.handle(1, rec.hookSecret, hook({ labels: ['Venta'] })), 'sent');
  assert.equal(sent[0].body.data[0].event_name, 'Purchase');
  assert.equal(sent[0].body.data[0].event_id, 'cw-1-39077-purchase');
  assert.match(marks[0][4].capi_enviado, /^Purchase · /);
  // y sin saleLabel guardado, "venta" no hace nada
  const t = setup();
  assert.equal(await t.sender.handle(1, t.rec.hookSecret, hook({ labels: ['venta'] })), 'skip:no_label');
});

test('candados por evento: otro evento de la misma conversación no queda bloqueado', async () => {
  const { sender, rec, sent } = setup();
  assert.equal(await sender.handle(1, rec.hookSecret, hook({ labels: ['leadsubmitted'] })), 'sent');
  // webhook atrasado (sin la marca todavía): leadsubmitted no se repite, qualifiedlead sí sale
  assert.equal(await sender.handle(1, rec.hookSecret, hook({ labels: ['leadsubmitted'] })), 'skip:already_sent');
  assert.equal(await sender.handle(1, rec.hookSecret, hook({ labels: ['leadsubmitted', 'qualifiedlead'] })), 'sent');
  assert.deepEqual(sent.map((x) => x.body.data.map((e) => e.event_name)), [['LeadSubmitted'], ['QualifiedLead']]);
});

test('no envía sin etiqueta, sin monto (purchase), sin clid, ya enviado o con secreto malo', async () => {
  const { sender, rec, sent } = setup();
  assert.equal(await sender.handle(1, 'malo', hook()), 'skip:bad_secret');
  assert.equal(await sender.handle(1, rec.hookSecret, hook({ labels: ['otra'] })), 'skip:no_label');
  assert.equal(await sender.handle(1, rec.hookSecret, hook({ custom_attributes: { ctwa_clid: 'x' } })), 'skip:no_amount');
  assert.equal(await sender.handle(1, rec.hookSecret, hook({ custom_attributes: { monto: 10 } })), 'skip:no_clid');
  assert.equal(await sender.handle(1, rec.hookSecret, hook({ custom_attributes: { ctwa_clid: 'x', monto: 10, capi_enviado: 'ya' } })), 'skip:already_sent');
  assert.equal(await sender.handle(1, rec.hookSecret, hook({ event: 'message_created' })), 'skip:event');
  assert.equal(await sender.handle(2, rec.hookSecret, hook()), 'skip:no_config');
  assert.equal(sent.length, 0);
});

test('código de prueba va en el envío y en la marca', async () => {
  const { sender, sent, marks } = setup();
  sender.store.set(1, { ...FIELDS, metaToken: '', testEventCode: 'TEST45836' });
  const secret = sender.store.get(1).hookSecret;
  assert.equal(await sender.handle(1, secret, hook()), 'sent');
  assert.equal(sent[0].body.test_event_code, 'TEST45836');
  assert.match(marks[0][4].capi_enviado, /prueba$/);
});

test('si Meta rechaza: nota privada con la etiqueta afectada y sin marca', async () => {
  const { sender, rec, notes, marks } = setup({ metaOk: false });
  assert.equal(await sender.handle(1, rec.hookSecret, hook({ labels: ['qualifiedlead', 'purchase'] })), 'error:meta');
  assert.equal(marks.length, 0);
  assert.match(notes[0][3], /Invalid token/);
  assert.match(notes[0][3], /"qualifiedlead", "purchase"/);
  assert.match(notes[0][3], /Integraciones → Integración Meta Ads/);
});

test('verifyDataset: token que solo envía eventos (#100) se acepta; token inválido (190) no', async () => {
  const mk = (first, me) => new CapiSender({ store: tmpStore(), cw: {}, log: silent, fetch: async (url) => {
    if (url.includes('/me?')) return { ok: !!me, json: async () => (me ? { id: '1' } : { error: { code: 190 } }) };
    return first;
  } });
  const perm = { ok: false, json: async () => ({ error: { code: 100, message: '(#100) Missing Permission' } }) };
  assert.equal(await mk(perm, true).verifyDataset('1', 't'), '');
  const bad = { ok: false, json: async () => ({ error: { code: 190, message: 'Invalid OAuth access token' } }) };
  await assert.rejects(mk(bad, true).verifyDataset('1', 't'), /Invalid OAuth/);
  const ok = { ok: true, json: async () => ({ id: '1', name: 'WABA' }) };
  assert.equal(await mk(ok, false).verifyDataset('1', 't'), 'WABA');
});

test('cuenta sin conexión (tras desactivar): el hook no envía nada a Meta', async () => {
  const { sender, rec, sent } = setup();
  assert.equal(sender.store.delete(1), true);
  assert.equal(sender.store.delete(1), false, 'idempotente');
  assert.equal(sender.store.get(1), null);
  assert.equal(await sender.handle(1, rec.hookSecret, hook()), 'skip:no_config');
  assert.equal(sent.length, 0);
  // y queda borrado también en el archivo
  assert.equal(new CapiStore({ file: sender.store.file, secret: 's3cr3t' }).get(1), null);
});
