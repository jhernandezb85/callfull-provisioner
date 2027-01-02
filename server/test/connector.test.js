'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const jsQR = require('jsqr');
const { JSDOM } = require('jsdom');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'connector.js'), 'utf8');

// ---------- QR ----------
function loadQR() {
  const win = { __ASTRA_CONNECTOR_TEST__: true };
  vm.runInNewContext(SRC, { window: win, document: {}, unescape, encodeURIComponent, Math, Array, Error });
  return win.__astraQR;
}

function decode(m) {
  const n = m.length, scale = 6, border = 4, W = (n + 2 * border) * scale;
  const px = new Uint8ClampedArray(W * W * 4).fill(255);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (m[y][x]) {
    for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
      const i = (((y + border) * scale + dy) * W + (x + border) * scale + dx) * 4;
      px[i] = px[i + 1] = px[i + 2] = 0;
    }
  }
  const r = jsQR(px, W, W);
  return r && r.data;
}

test('QR embebido: se puede decodificar (tamaños tipo WhatsApp y otros)', () => {
  const { qrEncode } = loadQR();
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=,@';
  let seed = 42;
  const rnd = (n) => { let s = ''; for (let i = 0; i < n; i++) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; s += chars[seed % chars.length]; } return s; };
  const texts = ['hola', 'ñandú ✓ 日本語', '2@' + rnd(150) + ',' + rnd(44) + ',' + rnd(44) + ',1', rnd(300), rnd(620), rnd(900)];
  for (const t of texts) assert.equal(decode(qrEncode(t)), t, 'len ' + t.length);
});

// ---------- inyección en el DOM ----------
const CARD = (title, extra = '') => `
  <button class="relative bg-n-solid-1 cursor-pointer rounded-2xl flex flex-col" ${extra}>
    <div class="relative"><div class="flex size-10 rounded-full bg-n-alpha-2"><span class="i-woot-api size-6"></span></div></div>
    <div class="flex flex-col items-start gap-1.5">
      <div class="flex items-center gap-2"><h3 class="capitalize">${title}</h3><span class="label">Beta</span></div>
      <p>desc ${title}</p>
    </div>
  </button>`;
const PAGE = `<div id="app"><div class="grid" id="grid">${['Website', 'Facebook', 'WhatsApp', 'API'].map((t) => CARD(t)).join('')}</div></div>`;

function boot(url, html = PAGE, cookie) {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url, runScripts: 'dangerously', pretendToBeVisual: true });
  if (cookie) dom.window.document.cookie = cookie;
  const s = dom.window.document.createElement('script');
  s.setAttribute('data-provisioner', 'https://prov.example.com');
  s.textContent = SRC;
  dom.window.document.body.appendChild(s);
  return dom;
}
const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms));

test('inserta la tarjeta con el estilo de las existentes en /settings/inboxes/new', async () => {
  const dom = boot('https://crm.example.com/app/accounts/7/settings/inboxes/new');
  await tick();
  const grid = dom.window.document.getElementById('grid');
  const card = grid.querySelector('[data-astra-card]');
  assert.ok(card, 'tarjeta insertada');
  assert.equal(grid.children.length, 5);
  assert.equal(card.querySelector('h3').textContent, 'WhatsApp + Llamadas');
  assert.match(card.className, /bg-n-solid-1/, 'hereda las clases de las demás');
  assert.ok(!card.querySelector('.label'), 'sin insignia Beta');
  assert.ok(card.querySelector('svg'), 'icono propio');
  // no duplica al mutar el DOM
  grid.appendChild(dom.window.document.createElement('i'));
  await tick();
  assert.equal(grid.querySelectorAll('[data-astra-card]').length, 1);
  dom.window.close();
});

test('SPA: aparece al navegar a la ruta con pushState', async () => {
  const dom = boot('https://crm.example.com/app/accounts/7/settings/inboxes');
  await tick();
  assert.equal(dom.window.document.querySelector('[data-astra-card]'), null);
  dom.window.history.pushState({}, '', '/app/accounts/7/settings/inboxes/new');
  await tick();
  assert.ok(dom.window.document.querySelector('[data-astra-card]'));
  dom.window.close();
});

test('no hace nada en otras rutas ni si no encuentra la rejilla', async () => {
  const other = boot('https://crm.example.com/app/accounts/7/dashboard');
  await tick();
  assert.equal(other.window.document.querySelector('[data-astra-card]'), null);
  other.window.close();
  const noGrid = boot('https://crm.example.com/app/accounts/7/settings/inboxes/new', '<div>otra pantalla</div>');
  await tick();
  assert.equal(noGrid.window.document.querySelector('[data-astra-card]'), null);
  assert.equal(noGrid.window.document.querySelector('.astra-ov'), null);
  noGrid.window.close();
});

test('clic abre el modal en español con los campos requeridos y valida el teléfono', async () => {
  const dom = boot('https://crm.example.com/app/accounts/7/settings/inboxes/new');
  await tick();
  const d = dom.window.document;
  d.querySelector('[data-astra-card]').click();
  const box = d.querySelector('.astra-md');
  assert.ok(box, 'modal abierto');
  assert.match(box.textContent, /Nombre de la bandeja/);
  assert.match(box.textContent, /Grabar llamadas/);
  assert.match(box.textContent, /Escanear QR/);
  assert.match(box.textContent, /Código de 8 caracteres/);
  d.getElementById('astra-phone').value = '12ab';
  [...box.querySelectorAll('button')].find((b) => b.textContent === 'Conectar').click();
  assert.match(box.querySelector('.astra-err').textContent, /número no es válido/);
  [...box.querySelectorAll('button')].find((b) => b.textContent === 'Cancelar').click();
  assert.equal(d.querySelector('.astra-ov'), null);
  dom.window.close();
});

test('sin cookie de sesión muestra un error claro y no llama al servicio', async () => {
  const dom = boot('https://crm.example.com/app/accounts/7/settings/inboxes/new');
  await tick();
  let called = false;
  dom.window.fetch = () => { called = true; return Promise.reject(new Error('no debe llamarse')); };
  const d = dom.window.document;
  d.querySelector('[data-astra-card]').click();
  d.getElementById('astra-phone').value = '5215512345678';
  [...d.querySelectorAll('.astra-md button')].find((b) => b.textContent === 'Conectar').click();
  await tick(100);
  assert.match(d.querySelector('.astra-md').textContent, /sesión de Chatwoot/);
  assert.equal(called, false);
  dom.window.close();
});

// ---------- configuración de una bandeja ya conectada ----------
const COOKIE = 'cw_d_session_info=' + encodeURIComponent(JSON.stringify({ 'access-token': 'AT', client: 'CL', uid: 'a@b.c' }));
// pestaña "Configuración" de una bandeja API (marcado de ConfigurationPage.vue)
const SETTINGS_PAGE = () => `<div class="grid settings"><header>Prueba</header>
  <section class="w-full overflow-auto py-8"><div class="max-w-7xl mx-auto w-full">
    <div class="mx-6 max-w-4xl" id="cfgtab"><div>
      <div><label>Inbox Identifier</label><pre>quKPcQRC1ZDr5BhQYacjhpuM</pre></div>
      <div class="flex gap-2 items-center"><input id="hmacMandatory" type="checkbox"><label for="hmacMandatory">HMAC</label></div>
    </div></div>
  </div></section></div>`;
// pestaña "Ajustes" (tiene el webhook, pero NO la casilla HMAC)
const AJUSTES_PAGE = `<section class="w-full overflow-auto py-8"><div class="max-w-7xl mx-auto w-full">
  <div class="flex mx-6"><label>URL de Webhook</label><input value="https://calls.example.com/api/sessions/abc/chatwoot/webhook"></div>
</div></section>`;

function mockApi(dom, routes) {
  const calls = [];
  dom.window.fetch = (url, opts) => {
    const u = new URL(url);
    const key = opts.method + ' ' + u.pathname;
    calls.push({ key, url, body: opts.body ? JSON.parse(opts.body) : undefined, headers: opts.headers });
    const h = routes[key];
    const [status, json] = h ? h(u, opts) : [404, { error: 'no' }];
    return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(json) });
  };
  return calls;
}

const MANAGED = { managed: true, connected: true, phone: '5215550001234', recording: true, mirrorApi: false, deviceMode: 'keep', deviceBot: true, readReceipts: false, contactDelete: 'delete', conversationStatus: 'pending', readMessages: false, alwaysOnline: false, importHistory: false, importHistoryDays: 30, mcpEndpoint: 'https://calls.example.com/mcp' };

test('ajustes de bandeja: muestra la tarjeta, guarda opciones y gestiona llaves MCP', async () => {
  const dom = boot('https://crm.example.com/app/accounts/1/settings/inboxes/38/configuration', SETTINGS_PAGE(), COOKIE);
  let keys = [];
  const calls = mockApi(dom, {
    'GET /inbox/settings': () => [200, MANAGED],
    'PUT /inbox/settings': (u, o) => [200, { ...MANAGED, ...JSON.parse(o.body) }],
    'GET /inbox/mcp-keys': () => [200, { endpoint: 'https://calls.example.com/mcp', max: 1, keys }],
    'POST /inbox/mcp-keys': (u, o) => {
      const b = JSON.parse(o.body);
      keys = [{ id: 'k1', name: b.name, prefix: 'acmcp_abc123', readOnly: b.readOnly, createdAt: '2026-11-23T00:00:00Z' }];
      return [201, { key: keys[0], secret: 'acmcp_SECRETO', endpoint: 'https://calls.example.com/mcp', url: 'https://calls.example.com/mcp/acmcp_SECRETO' }];
    },
  });
  const d = dom.window.document;
  // dispara el observador
  d.body.appendChild(d.createElement('i'));
  await tick(150);

  const card = d.querySelector('[data-astra-inbox="1/38"]');
  assert.ok(card, 'tarjeta insertada');
  assert.equal(d.getElementById('cfgtab').lastElementChild, card, 'al final de la pestaña Configuración');
  assert.match(card.textContent, /Conectado · \+5215550001234/);
  assert.match(card.textContent, /Conectar tu IA \(MCP\)/);
  assert.equal(calls.find((c) => c.key === 'GET /inbox/settings').url, 'https://prov.example.com/inbox/settings?accountId=1&inboxId=38');
  assert.match(card.textContent, /sin abrir conversaciones pendientes/);
  assert.match(card.textContent, /checks de entregado y leído/);
  assert.match(card.textContent, /Lo que escribes desde el celular entra/);
  assert.match(card.textContent, /Captain deja de responder/);
  const radios = [...card.querySelectorAll('input[type=radio][name^="astra-devmode"]')];
  assert.deepEqual(radios.map((r) => r.value), ['open', 'keep', 'note']);
  assert.equal(radios.find((r) => r.checked).value, 'keep', 'muestra la opción guardada');
  const delRadios = [...card.querySelectorAll('input[type=radio][name^="astra-delmode"]')];
  assert.deepEqual(delRadios.map((r) => r.value), ['note', 'delete']);
  assert.equal(delRadios.find((r) => r.checked).value, 'delete', 'muestra la opción guardada');
  assert.doesNotMatch(card.textContent, /No se pudo preparar el bot/, 'con bot no hay aviso');
  const aviso = card.querySelector('a[href="https://prov.example.com/aviso-ia"]');
  assert.ok(aviso, 'enlace al aviso');
  assert.equal(aviso.getAttribute('target'), '_blank');

  // guardar una opción
  const boxFor = (re) => [...card.querySelectorAll('label')].find((l) => re.test(l.textContent)).querySelector('input');
  const mirrorBox = boxFor(/enviados por API/);
  mirrorBox.checked = true; mirrorBox.dispatchEvent(new dom.window.Event('change'));
  await tick(80);
  const put = calls.find((c) => c.key === 'PUT /inbox/settings');
  assert.deepEqual(put.body, { mirrorApi: true, accountId: 1, inboxId: 38 });
  assert.match(card.textContent, /Los mensajes de tus grupos de WhatsApp aparecen en el CRM: una conversación por grupo, con el nombre de quien escribe\. Siempre entran abiertas y Captain no contesta en ellas\./);
  const groupsBox = boxFor(/Sincronizar grupos/);
  assert.equal(groupsBox.checked, false);
  groupsBox.checked = true; groupsBox.dispatchEvent(new dom.window.Event('change'));
  await tick(80);
  assert.deepEqual(calls.filter((c) => c.key === 'PUT /inbox/settings').pop().body, { groups: true, accountId: 1, inboxId: 38 });
  groupsBox.checked = false; groupsBox.dispatchEvent(new dom.window.Event('change'));
  await tick(80);
  assert.deepEqual(calls.filter((c) => c.key === 'PUT /inbox/settings').pop().body, { groups: false, accountId: 1, inboxId: 38 });
  const ticksBox = boxFor(/checks de entregado/);
  ticksBox.checked = true; ticksBox.dispatchEvent(new dom.window.Event('change'));
  await tick(80);
  assert.ok(calls.some((c) => c.key === 'PUT /inbox/settings' && c.body.readReceipts === true));
  assert.match(card.textContent, /Guardado ✓/);
  const note = radios.find((r) => r.value === 'note');
  note.checked = true; note.dispatchEvent(new dom.window.Event('change'));
  await tick(80);
  assert.ok(calls.some((c) => c.key === 'PUT /inbox/settings' && c.body.deviceMode === 'note'));
  const keepNote = delRadios.find((r) => r.value === 'note');
  keepNote.checked = true; keepNote.dispatchEvent(new dom.window.Event('change'));
  await tick(80);
  assert.ok(calls.some((c) => c.key === 'PUT /inbox/settings' && c.body.contactDelete === 'note'));
  assert.doesNotMatch(card.textContent, /datos de los anuncios/, 'los anuncios son de la cuenta, no de la bandeja');

  // conversaciones nuevas: abiertas / pendientes (Captain)
  assert.match(card.textContent, /Las conversaciones nuevas entran como/);
  const convRadios = [...card.querySelectorAll('input[type=radio][name^="astra-convmode"]')];
  assert.deepEqual(convRadios.map((r) => r.value), ['open', 'pending']);
  assert.equal(convRadios.find((r) => r.checked).value, 'pending', 'muestra la opción guardada');
  const openConv = convRadios.find((r) => r.value === 'open');
  openConv.checked = true; openConv.dispatchEvent(new dom.window.Event('change'));
  await tick(80);
  assert.ok(calls.some((c) => c.key === 'PUT /inbox/settings' && c.body.conversationStatus === 'open'));
  // archivar en WhatsApp <-> resolver en el CRM
  assert.match(card.textContent, /Al archivar un chat en WhatsApp/);
  const archRadios = [...card.querySelectorAll('input[type=radio][name^="astra-archmode"]')];
  assert.deepEqual(archRadios.map((r) => r.value), ['off', 'resolved', 'pending']);
  assert.equal(archRadios.find((r) => r.checked).value, 'off', 'por defecto no sincroniza');
  const archRes = archRadios.find((r) => r.value === 'resolved');
  archRes.checked = true; archRes.dispatchEvent(new dom.window.Event('change'));
  await tick(80);
  assert.ok(calls.some((c) => c.key === 'PUT /inbox/settings' && c.body.archiveSync === 'resolved'));
  // leer automáticamente y siempre en línea
  const readBox = boxFor(/Leer mensajes automáticamente/);
  readBox.checked = true; readBox.dispatchEvent(new dom.window.Event('change'));
  await tick(80);
  assert.ok(calls.some((c) => c.key === 'PUT /inbox/settings' && c.body.readMessages === true));
  const onlineBox = boxFor(/Siempre en línea/);
  onlineBox.checked = true; onlineBox.dispatchEvent(new dom.window.Event('change'));
  await tick(80);
  assert.ok(calls.some((c) => c.key === 'PUT /inbox/settings' && c.body.alwaysOnline === true));
  assert.match(card.textContent, /deja de recibir notificaciones/);

  // crear llave MCP: el botón está bloqueado hasta aceptar el aviso
  const createBtn = [...card.querySelectorAll('button')].find((b) => b.textContent === 'Crear llave');
  assert.equal(createBtn.disabled, true, 'sin aceptar el aviso no se puede crear');
  const accept = [...card.querySelectorAll('label')].find((l) => /Leí y acepto/.test(l.textContent)).querySelector('input');
  accept.checked = true; accept.dispatchEvent(new dom.window.Event('change'));
  assert.equal(createBtn.disabled, false);
  card.querySelector('input[type=text]').value = 'Mi bot';
  createBtn.click();
  await tick(150);
  assert.deepEqual(calls.find((c) => c.key === 'POST /inbox/mcp-keys').body, { accountId: 1, inboxId: 38, name: 'Mi bot', readOnly: false });
  assert.equal(card.querySelector('.astra-secret').textContent, 'https://calls.example.com/mcp/acmcp_SECRETO');
  assert.match(card.textContent, /no podrás volver a verla ni crear otra/);
  assert.match(card.querySelector('table.astra-keys').textContent, /Mi bot/);

  // con la llave ya creada: no se puede crear otra ni revocar desde Chatwoot
  assert.equal(createBtn.closest('div[style]').style.display, 'none', 'formulario oculto');
  assert.ok(![...card.querySelectorAll('button')].some((b) => b.textContent === 'Revocar'));
  assert.match(card.textContent, /contacta a soporte/);
  dom.window.close();
});

test('ajustes de bandeja: no hace nada si la bandeja no es de AstraCalls o en otra pestaña', async () => {
  const notManaged = boot('https://crm.example.com/app/accounts/1/settings/inboxes/5', SETTINGS_PAGE(), COOKIE);
  mockApi(notManaged, { 'GET /inbox/settings': () => [404, { error: 'Esta bandeja no está conectada', code: 'not_managed' }] });
  notManaged.window.document.body.appendChild(notManaged.window.document.createElement('i'));
  await tick(120);
  assert.equal(notManaged.window.document.querySelector('[data-astra-inbox]'), null);
  notManaged.window.close();

  const otherTab = boot('https://crm.example.com/app/accounts/1/settings/inboxes/38', AJUSTES_PAGE, COOKIE);
  const calls = mockApi(otherTab, { 'GET /inbox/settings': () => [200, MANAGED] });
  otherTab.window.document.body.appendChild(otherTab.window.document.createElement('i'));
  await tick(120);
  assert.equal(otherTab.window.document.querySelector('[data-astra-inbox]'), null);
  assert.equal(calls.length, 0, 'ni siquiera consulta');
  otherTab.window.close();
});

test('ajustes de bandeja sin conectar: tarjeta "Conectar este número" que abre el modal con esa bandeja', async () => {
  const dom = boot('https://crm.example.com/app/accounts/7/settings/inboxes/14/configuration', SETTINGS_PAGE(), COOKIE);
  const calls = mockApi(dom, {
    'GET /inbox/settings': () => [404, { error: 'Esta bandeja no está conectada', code: 'not_managed' }],
    'GET /inbox/available': () => [200, { inboxes: [{ id: 9, name: 'Otra' }, { id: 14, name: 'Erika', otherProvider: true }] }],
    'GET /inbox/recoverable': () => [200, { numbers: [{ sessionId: 'old1', name: 'Viejo', phone: '5215500000000', purgeAt: Date.now() + 3600000 }] }],
    'POST /provision': () => [500, { error: 'x' }],
  });
  const d = dom.window.document;
  d.body.appendChild(d.createElement('i'));
  await tick(200);
  const card = d.querySelector('[data-astra-inbox="7/14"][data-astra-connect]');
  assert.ok(card, 'tarjeta de conexión insertada');
  assert.equal(d.getElementById('cfgtab').lastElementChild, card);
  assert.match(card.textContent, /Sin conectar/);
  assert.match(card.textContent, /Se mantiene:/);
  assert.match(card.textContent, /Cambia:/);
  assert.match(card.textContent, /historial de conversaciones/);
  assert.match(card.querySelector('.astra-alert').textContent, /otro proveedor/);
  assert.equal(card.querySelectorAll('input').length, 0, 'no hay opciones hasta conectar');

  [...card.querySelectorAll('button')].find((b) => b.textContent === 'Conectar este número').click();
  await tick(80);
  const md = d.querySelector('.astra-ov .astra-md');
  assert.ok(md, 'abre el modal');
  const sel = d.getElementById('astra-existing');
  assert.equal(sel.value, '14', 'bandeja ya elegida');
  assert.equal(sel.disabled, true, 'no se puede cambiar');
  assert.equal(d.getElementById('astra-target-existing').closest('label').style.display, 'none', 'sin elegir nueva/existente');
  assert.equal(d.getElementById('astra-recover').closest('div').parentNode.style.display, 'none', 'sin recuperar números');
  assert.equal(md.querySelector('.astra-alert').style.display, '', 'aviso de otro proveedor');
  [...md.querySelectorAll('button')].find((b) => b.textContent === 'Conectar').click();
  await tick(40);
  assert.match(md.querySelector('.astra-err').textContent, /Escribe tu número de WhatsApp/, 'el número es obligatorio');
  assert.ok(!calls.some((c) => c.key === 'POST /provision'), 'sin número no se envía nada');
  d.getElementById('astra-phone').value = '5215512345678';
  [...md.querySelectorAll('button')].find((b) => b.textContent === 'Conectar').click();
  await tick(80);
  const b = calls.find((c) => c.key === 'POST /provision').body;
  assert.equal(b.existingInboxId, 14);
  assert.equal(b.importHistory, false);
  assert.equal(b.recoverSessionId, undefined);
  dom.window.close();
});

test('ajustes de bandeja sin conectar: nada si no es administrador o la bandeja no se puede conectar', async () => {
  for (const available of [() => [403, { error: 'no', code: 'forbidden' }], () => [200, { inboxes: [{ id: 9, name: 'Otra' }] }]]) {
    const dom = boot('https://crm.example.com/app/accounts/7/settings/inboxes/14/configuration', SETTINGS_PAGE(), COOKIE);
    mockApi(dom, {
      'GET /inbox/settings': () => [404, { error: 'no', code: 'not_managed' }],
      'GET /inbox/available': available,
    });
    dom.window.document.body.appendChild(dom.window.document.createElement('i'));
    await tick(150);
    assert.equal(dom.window.document.querySelector('[data-astra-inbox]'), null);
    dom.window.close();
  }
});

test('el modal envía historial y espejo de API', async () => {
  const dom = boot('https://crm.example.com/app/accounts/7/settings/inboxes/new', PAGE, COOKIE);
  await tick();
  const calls = mockApi(dom, { 'POST /provision': () => [500, { error: 'x' }] });
  const d = dom.window.document;
  d.querySelector('[data-astra-card]').click();
  d.getElementById('astra-phone').value = '5215512345678';
  d.getElementById('astra-hist').checked = true;
  d.getElementById('astra-hist').dispatchEvent(new dom.window.Event('change'));
  d.getElementById('astra-hist-days').value = '90';
  d.getElementById('astra-mirror').checked = true;
  [...d.querySelectorAll('.astra-md button')].find((b) => b.textContent === 'Conectar').click();
  await tick(80);
  const b = calls.find((c) => c.key === 'POST /provision').body;
  assert.equal(b.importHistory, true);
  assert.equal(b.importHistoryDays, 90);
  assert.equal(b.mirrorApi, true);
  assert.equal(b.groups, true, 'Sincronizar grupos viene marcada por defecto');
  dom.window.close();
});

test('el modal envía groups false si se desmarca la casilla', async () => {
  const dom = boot('https://crm.example.com/app/accounts/7/settings/inboxes/new', PAGE, COOKIE);
  await tick();
  const calls = mockApi(dom, { 'POST /provision': () => [500, { error: 'x' }] });
  const d = dom.window.document;
  d.querySelector('[data-astra-card]').click();
  d.getElementById('astra-phone').value = '5215512345678';
  assert.match(d.querySelector('.astra-md').textContent, /Sincronizar grupos/);
  d.getElementById('astra-groups').checked = false;
  [...d.querySelectorAll('.astra-md button')].find((b) => b.textContent === 'Conectar').click();
  await tick(80);
  assert.equal(calls.find((c) => c.key === 'POST /provision').body.groups, false);
  dom.window.close();
});

test('flujo completo con cookie devise: envía headers, muestra QR y luego ¡Listo!', async () => {
  const cookie = 'cw_d_session_info=' + encodeURIComponent(JSON.stringify({ 'access-token': 'AT', client: 'CL', uid: 'a@b.c', expiry: '1' }));
  const dom = boot('https://crm.example.com/app/accounts/7/settings/inboxes/new', PAGE, cookie);
  await tick();
  const seen = [];
  let polls = 0;
  dom.window.fetch = (url, opts) => {
    const json = (o, status = 200) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(o) });
    if (String(url).includes('/inbox/available')) return json({ inboxes: [] });
    if (String(url).includes('/inbox/recoverable')) return json({ numbers: [] });
    if (String(url).includes('/account/capi')) return json({ ads: false, capiReady: false, attributes: [] });
    seen.push({ url, method: opts.method, headers: opts.headers, body: opts.body });
    if (opts.method === 'POST') return json({ provisionId: 'P1' }, 201);
    polls++;
    if (polls === 1) return json({ state: 'qr', qr: '2@abc,def,ghi', inboxId: 55, accountId: 7 });
    return json({ state: 'connected', connectedPhone: '5215512345678', inboxId: 55, accountId: 7 });
  };
  const d = dom.window.document;
  d.querySelector('[data-astra-card]').click();
  d.getElementById('astra-name').value = 'Ventas';
  d.getElementById('astra-phone').value = '+52 55 1234 5678';
  [...d.querySelectorAll('.astra-md button')].find((b) => b.textContent === 'Conectar').click();
  await tick(100);

  assert.equal(seen[0].url, 'https://prov.example.com/provision');
  assert.deepEqual(seen[0].headers['access-token'], 'AT');
  assert.equal(seen[0].headers.client, 'CL');
  assert.equal(seen[0].headers.uid, 'a@b.c');
  const body = JSON.parse(seen[0].body);
  assert.deepEqual(body, {
    accountId: 7, inboxName: 'Ventas', phone: '525512345678', record: true, method: 'qr',
    mirrorApi: false, groups: true, metaAds: false, importHistory: false, importHistoryDays: 30,
  });
  assert.ok(d.querySelector('.astra-qr svg'), 'QR renderizado');
  assert.match(d.querySelector('.astra-md').textContent, /Dispositivos vinculados/);
  // nunca se muestran las llaves
  assert.ok(!d.body.textContent.includes('AT') || !d.querySelector('.astra-md').textContent.includes('access-token'));

  await tick(2300); // siguiente sondeo
  assert.match(d.querySelector('.astra-md').textContent, /¡Listo!/);
  dom.window.close();
});

// página de Integraciones (marcado de IntegrationItem.vue)
const INTEGRATION = (id, name, enabled) => `<div class="flex flex-col flex-1 p-4 bg-n-card rounded-xl">
  <div class="flex items-start justify-between"><div class="flex h-12 w-12 mb-2"><img src="/dashboard/images/integrations/${id}.png" alt="${name}"><img src="/dashboard/images/integrations/${id}-dark.png" alt="${name}"></div>
  <span class="label ${enabled ? 'bg-n-teal-3 text-n-teal-11' : 'bg-n-slate-3 text-n-slate-11'}">${enabled ? 'Activado' : 'Deshabilitado'}</span></div>
  <div class="flex flex-col m-0 flex-1"><div class="font-medium mb-2 flex justify-between items-center"><span class="text-heading-3">${name}</span>
  <a href="/app/accounts/1/settings/integrations/${id}"><button>Configurar</button></a></div><p>Descripción de ${name}</p></div></div>`;
const INTEGRATIONS_PAGE = `<div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4" id="grid">${INTEGRATION('webhook', 'Webhook', false)}${INTEGRATION('openai', 'OpenAI', true)}${INTEGRATION('dialogflow', 'Dialogflow', false)}</div>`;
const ATTR = (key, name, present) => ({ key, name, present });
const ADS_OFF = { ads: false, capiReady: false, attributes: [ATTR('ctwa_clid', 'Anuncio · Click ID', false), ATTR('meta_ad_id', 'Anuncio · ID', false), ATTR('anuncio_titulo', 'Anuncio · Título', false), ATTR('monto', 'Monto de la venta', false)] };
const ADS_ON = { ads: true, capiReady: false, attributes: ADS_OFF.attributes.map((a) => ({ ...a, present: a.key !== 'monto' })) };
const EVENTS = [
  { label: 'leadsubmitted', event: 'LeadSubmitted', description: 'Meta: el contacto dejó sus datos o mostró interés real.' },
  { label: 'qualifiedlead', event: 'QualifiedLead', description: 'Meta: contacto calificado (cumple el perfil, agendó visita o cita).' },
  { label: 'purchase', event: 'Purchase', description: 'Meta: venta cerrada. Llena el monto antes de poner la etiqueta.' },
];
const CAPI_READY = { ads: true, capiReady: true, attributes: ADS_OFF.attributes.map((a) => ({ ...a, present: true })), meta: { available: true, config: null }, events: EVENTS };
const findBtn = (md, text) => [...md.querySelectorAll('button')].find((b) => b.textContent === text);

const openCard = (dom) => dom.window.document.querySelector('[data-astra-capi="1"]').querySelector('a')
  .dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }));
const tickCheck = (dom, ck) => { ck.checked = true; ck.dispatchEvent(new dom.window.Event('change')); };

test('Integraciones: tarjeta "Integración Meta Ads" con dos casillas; anuncios no activa CAPI', async () => {
  const dom = boot('https://crm.example.com/app/accounts/1/settings/integrations', INTEGRATIONS_PAGE, COOKIE);
  const calls = mockApi(dom, {
    'GET /account/capi': () => [200, ADS_OFF],
    'POST /account/ads': () => [200, ADS_ON],
  });
  const d = dom.window.document;
  d.body.appendChild(d.createElement('i'));
  await tick(150);
  const card = d.querySelector('[data-astra-capi="1"]');
  assert.ok(card, 'tarjeta insertada');
  assert.equal(d.getElementById('grid').lastElementChild, card, 'al final de la rejilla');
  assert.match(card.textContent, /Integración Meta Ads/);
  assert.match(card.textContent, /Deshabilitado/);
  assert.doesNotMatch(card.textContent, /Webhook|OpenAI|Dialogflow/, 'sin textos de la tarjeta copiada');
  assert.equal(card.querySelectorAll('img').length, 0, 'icono propio');
  assert.equal(calls[0].url, 'https://prov.example.com/account/capi?accountId=1');
  openCard(dom);
  assert.equal(dom.window.location.pathname, '/app/accounts/1/settings/integrations', 'no navega');
  let md = d.querySelector('.astra-md');
  assert.match(md.querySelector('h2').textContent, /Integración Meta Ads/);
  assert.match(md.textContent, /Click ID/);
  assert.equal(md.querySelectorAll('input[type=checkbox]').length, 2);
  assert.match(md.querySelector('#astra-ads-acct').closest('label').textContent, /Recibir datos de anuncios de Meta/);
  assert.match(md.querySelector('#astra-capi-acct').closest('label').textContent, /Activar API de conversiones \(CAPI\)/);
  assert.equal(md.querySelector('#astra-ads-acct').checked, false);
  assert.equal(md.querySelector('#astra-capi-acct').checked, false, 'desmarcadas por defecto');
  assert.equal(md.querySelectorAll('button').length, 1, 'sin botones Activar: cada casilla aplica al marcarla');
  tickCheck(dom, md.querySelector('#astra-ads-acct'));
  assert.match(d.querySelector('.astra-md').textContent, /Activando…/);
  await tick(150);
  assert.ok(calls.some((c) => c.key === 'POST /account/ads' && c.body.accountId === 1));
  assert.equal(calls.filter((c) => c.key === 'POST /account/capi').length, 0);
  md = d.querySelector('.astra-md');
  assert.equal(md.querySelector('#astra-ads-acct').checked, true);
  assert.equal(md.querySelector('#astra-ads-acct').disabled, false, 'ya se puede desmarcar (con confirmación)');
  assert.doesNotMatch(md.textContent, /borra los atributos/);
  assert.equal(md.querySelector('#astra-capi-acct').checked, false, 'anuncios no activa CAPI');
  assert.equal(md.querySelector('#astra-capi-acct').disabled, false);
  assert.match(d.querySelector('[data-astra-capi="1"]').textContent, /Activado/, 'la tarjeta cambia de estado');
});

test('Integraciones: CAPI activa también los anuncios y deja los anuncios bloqueados', async () => {
  const dom = boot('https://crm.example.com/app/accounts/1/settings/integrations', INTEGRATIONS_PAGE, COOKIE);
  const calls = mockApi(dom, {
    'GET /account/capi': () => [200, ADS_OFF],
    'POST /account/capi': () => [200, CAPI_READY],
  });
  const d = dom.window.document;
  d.body.appendChild(d.createElement('i'));
  await tick(150);
  openCard(dom);
  tickCheck(dom, d.querySelector('#astra-capi-acct'));
  await tick(150);
  assert.ok(calls.some((c) => c.key === 'POST /account/capi' && c.body.accountId === 1));
  assert.equal(calls.filter((c) => c.key === 'POST /account/ads').length, 0);
  const md = d.querySelector('.astra-md');
  for (const id of ['#astra-ads-acct', '#astra-capi-acct']) assert.equal(md.querySelector(id).checked, true, id);
  assert.equal(md.querySelector('#astra-ads-acct').disabled, true, 'anuncios bloqueada con CAPI activo');
  assert.equal(md.querySelector('#astra-capi-acct').disabled, false, 'CAPI se puede desmarcar (con confirmación)');
  assert.match(md.textContent, /La API de conversiones necesita los anuncios activos/);
  assert.match(md.textContent, /Conexión con Meta/);
  assert.match(md.textContent, /Falta conectar con Meta: todavía no se envía nada/);
  assert.ok(md.querySelector('input[type=password]'), 'campos de conexión en el mismo modal, sin reabrir');
  assert.ok(findBtn(md, 'Conectar con Meta'));
});

test('Integraciones: CAPI activo muestra la lista de etiquetas de eventos y no el campo "Etiqueta de venta"', async () => {
  const dom = boot('https://crm.example.com/app/accounts/1/settings/integrations', INTEGRATIONS_PAGE, COOKIE);
  const calls = mockApi(dom, {
    'GET /account/capi': () => [200, { ...CAPI_READY, meta: { available: true, config: { datasetId: '1449035617173447', wabaId: '2061295954353574', currency: 'PEN', tokenHint: '…xxxx' } } }],
    'POST /account/capi/meta': () => [200, CAPI_READY],
  });
  const d = dom.window.document;
  d.body.appendChild(d.createElement('i'));
  await tick(150);
  openCard(dom);
  const md = d.querySelector('.astra-md');
  assert.doesNotMatch(md.textContent, /Etiqueta de venta/);
  assert.match(md.textContent, /Pon estas etiquetas en la conversación cuando pase cada cosa\. Cada una se avisa a Meta una sola vez:/);
  const items = [...md.querySelectorAll('li')].map((li) => li.textContent);
  for (const e of EVENTS) assert.ok(items.some((t) => t.includes(e.label) && t.includes(e.event) && t.includes(e.description)), e.label);
  assert.match(md.textContent, /Si tus ventas tardan más de una semana, usa también leadsubmitted y qualifiedlead: Meta aprende con lo que pasa en los primeros días\./);
  // guardar la conexión no manda saleLabel
  findBtn(md, 'Guardar conexión').click();
  await tick(150);
  const save = calls.find((c) => c.key === 'POST /account/capi/meta');
  assert.ok(save);
  assert.equal('saleLabel' in save.body, false);
});

const untick = (dom, ck) => { ck.checked = false; ck.dispatchEvent(new dom.window.Event('change')); };
const CAPI_OLD = { ads: false, capiReady: true, attributes: ADS_OFF.attributes.map((a) => ({ ...a, present: a.key !== 'anuncio_titulo' })), meta: { available: true, config: null } };

test('Integraciones: CAPI activo con anuncios incompletos → la casilla de anuncios se puede marcar', async () => {
  const dom = boot('https://crm.example.com/app/accounts/1/settings/integrations', INTEGRATIONS_PAGE, COOKIE);
  const calls = mockApi(dom, { 'GET /account/capi': () => [200, CAPI_OLD], 'POST /account/ads': () => [200, CAPI_READY] });
  const d = dom.window.document;
  d.body.appendChild(d.createElement('i'));
  await tick(150);
  openCard(dom);
  let md = d.querySelector('.astra-md');
  const ck = md.querySelector('#astra-ads-acct');
  assert.equal(ck.checked, false);
  assert.equal(ck.disabled, false, 'no queda bloqueada');
  assert.match(md.textContent, /Faltan atributos del anuncio: marca la casilla para crearlos/);
  assert.doesNotMatch(md.textContent, /necesita los anuncios activos/);
  tickCheck(dom, ck);
  await tick(150);
  assert.ok(calls.some((c) => c.key === 'POST /account/ads'));
  md = d.querySelector('.astra-md');
  assert.equal(md.querySelector('#astra-ads-acct').checked, true);
  assert.match(md.textContent, /necesita los anuncios activos/);
});

test('Integraciones: desmarcar CAPI pide confirmación; Cancelar no cambia nada; Desactivar llama a /account/capi/off', async () => {
  const dom = boot('https://crm.example.com/app/accounts/1/settings/integrations', INTEGRATIONS_PAGE, COOKIE);
  const calls = mockApi(dom, { 'GET /account/capi': () => [200, CAPI_READY], 'POST /account/capi/off': () => [200, ADS_ON] });
  const d = dom.window.document;
  d.body.appendChild(d.createElement('i'));
  await tick(150);
  openCard(dom);
  let md = d.querySelector('.astra-md');
  untick(dom, md.querySelector('#astra-capi-acct'));
  assert.equal(md.querySelector('#astra-capi-acct').checked, true, 'sigue marcada hasta confirmar');
  assert.match(md.textContent, /Se dejará de avisar las ventas a Meta y se borrará la conexión \(conjunto de datos y token\)\. Para volver a activarla tendrás que pegar el token otra vez\. Lo que ya está guardado en las conversaciones \(monto, venta enviada\) no se borra\./);
  assert.ok(findBtn(md, 'Desactivar') && findBtn(md, 'Cancelar'));
  findBtn(md, 'Cancelar').click();
  assert.doesNotMatch(md.textContent, /Se dejará de avisar/);
  assert.equal(calls.filter((c) => c.key.includes('/off')).length, 0);
  assert.equal(md.querySelector('#astra-capi-acct').checked, true);
  untick(dom, md.querySelector('#astra-capi-acct'));
  findBtn(md, 'Desactivar').click();
  await tick(150);
  assert.ok(calls.some((c) => c.key === 'POST /account/capi/off' && c.body.accountId === 1));
  md = d.querySelector('.astra-md');
  assert.equal(md.querySelector('#astra-capi-acct').checked, false);
  assert.equal(md.querySelector('#astra-ads-acct').checked, true);
  assert.equal(md.querySelector('#astra-ads-acct').disabled, false, 'con CAPI apagado, anuncios se puede desmarcar');
});

test('Integraciones: desactivar anuncios pide confirmación y llama a /account/ads/off; si falla, sigue marcada con el error', async () => {
  const dom = boot('https://crm.example.com/app/accounts/1/settings/integrations', INTEGRATIONS_PAGE, COOKIE);
  let fail = true;
  const calls = mockApi(dom, { 'GET /account/capi': () => [200, ADS_ON], 'POST /account/ads/off': () => (fail ? [502, { error: 'Chatwoot no responde' }] : [200, ADS_OFF]) });
  const d = dom.window.document;
  d.body.appendChild(d.createElement('i'));
  await tick(150);
  openCard(dom);
  let md = d.querySelector('.astra-md');
  assert.doesNotMatch(md.textContent, /borra los atributos/);
  untick(dom, md.querySelector('#astra-ads-acct'));
  assert.match(md.textContent, /Las conversaciones nuevas no guardarán los datos del anuncio\. Lo que ya está guardado no se borra\. Puede tardar unos minutos\./);
  findBtn(md, 'Desactivar').click();
  await tick(150);
  assert.match(d.querySelector('.astra-err').textContent, /Chatwoot no responde/);
  assert.equal(d.querySelector('#astra-ads-acct').checked, true);
  assert.equal(d.querySelector('#astra-ads-acct').disabled, false);
  fail = false;
  findBtn(d.querySelector('.astra-md'), 'Desactivar').click();
  await tick(150);
  assert.equal(calls.filter((c) => c.key === 'POST /account/ads/off').length, 2);
  md = d.querySelector('.astra-md');
  assert.equal(md.querySelector('#astra-ads-acct').checked, false);
  assert.match(md.textContent, /Guarda en cada conversación el anuncio/);
});

test('Integraciones: si falla al activar, la casilla se desmarca y se muestra el error', async () => {
  const dom = boot('https://crm.example.com/app/accounts/1/settings/integrations', INTEGRATIONS_PAGE, COOKIE);
  mockApi(dom, { 'GET /account/capi': () => [200, ADS_OFF], 'POST /account/ads': () => [502, { error: 'Chatwoot no responde' }] });
  const d = dom.window.document;
  d.body.appendChild(d.createElement('i'));
  await tick(150);
  openCard(dom);
  tickCheck(dom, d.querySelector('#astra-ads-acct'));
  await tick(150);
  assert.equal(d.querySelector('#astra-ads-acct').checked, false);
  assert.equal(d.querySelector('#astra-ads-acct').disabled, false);
  assert.match(d.querySelector('.astra-err').textContent, /Chatwoot no responde/);
});

test('el formulario de nueva bandeja: casilla desmarcada por defecto, con enlace a Integraciones, y se envía marcada', async () => {
  const dom = boot('https://crm.example.com/app/accounts/7/settings/inboxes/new', PAGE, COOKIE);
  await tick();
  const calls = mockApi(dom, { 'POST /provision': () => [500, { error: 'x' }], 'GET /account/capi': () => [200, ADS_OFF] });
  const d = dom.window.document;
  d.querySelector('[data-astra-card]').click();
  await tick(50);
  const md = d.querySelector('.astra-md');
  const ads = d.getElementById('astra-ads');
  assert.equal(ads.checked, false);
  assert.equal(ads.disabled, false);
  assert.match(ads.closest('label').textContent, /Recibir datos de anuncios de Meta/);
  assert.match(md.textContent, /Activa esta opción si este número se utiliza para recibir anuncios desde Meta Ads\. La API de conversiones \(CAPI\) se configura en Integraciones → Integración Meta Ads\./);
  const link = [...md.querySelectorAll('a')].find((a) => a.textContent === 'Integraciones → Integración Meta Ads');
  assert.equal(link.getAttribute('href'), '/app/accounts/7/settings/integrations');
  assert.doesNotMatch(md.textContent, /cliente.*anuncio|anuncio.*cliente/);
  d.getElementById('astra-phone').value = '5215512345678';
  ads.checked = true;
  findBtn(md, 'Conectar').click();
  await tick(80);
  assert.equal(calls.find((c) => c.key === 'POST /provision').body.metaAds, true);
  dom.window.close();
});

test('el formulario: si los anuncios ya están activos, casilla marcada y bloqueada y no se envía', async () => {
  const dom = boot('https://crm.example.com/app/accounts/7/settings/inboxes/new', PAGE, COOKIE);
  await tick();
  const calls = mockApi(dom, { 'POST /provision': () => [500, { error: 'x' }], 'GET /account/capi': () => [200, ADS_ON] });
  const d = dom.window.document;
  d.querySelector('[data-astra-card]').click();
  await tick(50);
  const md = d.querySelector('.astra-md');
  const ads = d.getElementById('astra-ads');
  assert.equal(ads.checked, true);
  assert.equal(ads.disabled, true);
  assert.match(md.textContent, /Ya activado en esta cuenta\. La API de conversiones \(CAPI\) se configura en Integraciones → Integración Meta Ads\./);
  assert.ok([...md.querySelectorAll('a')].some((a) => a.getAttribute('href') === '/app/accounts/7/settings/integrations'));
  d.getElementById('astra-phone').value = '5215512345678';
  findBtn(md, 'Conectar').click();
  await tick(80);
  assert.equal(calls.find((c) => c.key === 'POST /provision').body.metaAds, false);
  dom.window.close();
});

test('el formulario: si falla la consulta del estado, la casilla sigue disponible', async () => {
  const dom = boot('https://crm.example.com/app/accounts/7/settings/inboxes/new', PAGE, COOKIE);
  await tick();
  mockApi(dom, { 'GET /account/capi': () => [500, { error: 'x' }] });
  const d = dom.window.document;
  d.querySelector('[data-astra-card]').click();
  await tick(50);
  assert.equal(d.getElementById('astra-ads').disabled, false);
  assert.equal(d.getElementById('astra-ads').checked, false);
  dom.window.close();
});

test('al terminar, si no se pudieron crear los atributos del anuncio, se muestra el aviso', async () => {
  const dom = boot('https://crm.example.com/app/accounts/7/settings/inboxes/new', PAGE, COOKIE);
  await tick();
  mockApi(dom, {
    'POST /provision': () => [201, { provisionId: 'P1' }],
    'GET /provision/P1/status': () => [200, { state: 'connected', connectedPhone: '5215512345678', inboxId: 55, accountId: 7, warning: 'La bandeja quedó lista, pero no se pudieron crear los atributos del anuncio. Puedes activarlos en Integraciones → Integración Meta Ads.' }],
  });
  const d = dom.window.document;
  d.querySelector('[data-astra-card]').click();
  d.getElementById('astra-phone').value = '5215512345678';
  findBtn(d.querySelector('.astra-md'), 'Conectar').click();
  await tick(200);
  assert.match(d.querySelector('.astra-md').textContent, /¡Listo!/);
  assert.match(d.querySelector('.astra-md').textContent, /no se pudieron crear los atributos del anuncio/);
  dom.window.close();
});

test('Integraciones: si no es administrador no aparece la tarjeta', async () => {
  const dom = boot('https://crm.example.com/app/accounts/1/settings/integrations', INTEGRATIONS_PAGE, COOKIE);
  mockApi(dom, { 'GET /account/capi': () => [403, { error: 'no' }] });
  const d = dom.window.document;
  d.body.appendChild(d.createElement('i'));
  await tick(150);
  assert.equal(d.querySelector('[data-astra-capi]'), null);
});

test('el modal permite elegir una bandeja existente y desactiva la importación', async () => {
  const dom = boot('https://crm.example.com/app/accounts/7/settings/inboxes/new', PAGE, COOKIE);
  await tick();
  const calls = mockApi(dom, {
    'GET /inbox/available': () => [200, { inboxes: [{ id: 50, name: 'WhatsApp Ventas' }] }],
    'POST /provision': () => [500, { error: 'x' }],
  });
  const d = dom.window.document;
  d.querySelector('[data-astra-card]').click();
  await tick(50);
  const sel = d.getElementById('astra-existing');
  assert.equal(sel.disabled, false);
  assert.ok([...sel.options].some((o) => o.value === '50' && /WhatsApp Ventas/.test(o.textContent)));
  const rOld = d.getElementById('astra-target-existing');
  rOld.checked = true;
  rOld.dispatchEvent(new dom.window.Event('change'));
  assert.equal(d.getElementById('astra-hist').disabled, true);
  assert.match(d.querySelector('.astra-md').textContent, /no es necesario, el historial de esta bandeja ya está en el CRM/);
  assert.equal(d.getElementById('astra-hist').closest('label').parentNode.style.display, 'none', 'se oculta la opción de importar');
  d.getElementById('astra-phone').value = '5215512345678';
  const go = () => [...d.querySelectorAll('.astra-md button')].find((b) => b.textContent === 'Conectar').click();
  go();
  assert.match(d.querySelector('.astra-err').textContent, /Elige la bandeja/);
  sel.value = '50';
  go();
  await tick(80);
  const b = calls.find((c) => c.key === 'POST /provision').body;
  assert.equal(b.existingInboxId, 50);
  assert.equal(b.importHistory, false);
  dom.window.close();
});

test('bandeja que viene de otro proveedor: muestra el aviso con alerta', async () => {
  const dom = boot('https://crm.example.com/app/accounts/7/settings/inboxes/new', PAGE, COOKIE);
  await tick();
  mockApi(dom, {
    'GET /inbox/available': () => [200, { inboxes: [{ id: 50, name: 'Correo API', otherProvider: false }, { id: 60, name: 'WhatsApp Evo', otherProvider: true }] }],
  });
  const d = dom.window.document;
  d.querySelector('[data-astra-card]').click();
  await tick(50);
  const rOld = d.getElementById('astra-target-existing');
  rOld.checked = true;
  rOld.dispatchEvent(new dom.window.Event('change'));
  const sel = d.getElementById('astra-existing');
  const alert = d.querySelector('.astra-alert');
  sel.value = '50'; sel.dispatchEvent(new dom.window.Event('change'));
  assert.equal(alert.style.display, 'none');
  sel.value = '60'; sel.dispatchEvent(new dom.window.Event('change'));
  assert.equal(alert.style.display, '');
  assert.match(alert.textContent, /otro proveedor/);
  assert.match(alert.textContent, /no se podrá deshacer/);
  dom.window.close();
});

const PURGE_AT = new Date(2031, 2, 7, 12, 0, 0).getTime();

test('recuperar un número desvinculado: aparece solo si hay, precarga el número y lo envía', async () => {
  const dom = boot('https://crm.example.com/app/accounts/7/settings/inboxes/new', PAGE, COOKIE);
  await tick();
  const calls = mockApi(dom, {
    'GET /inbox/available': () => [200, { inboxes: [] }],
    'GET /inbox/recoverable': () => [200, { numbers: [{ sessionId: 'old1', name: 'Ventas viejo', phone: '5215500000000', purgeAt: PURGE_AT }] }],
    'POST /provision': () => [500, { error: 'x' }],
  });
  const d = dom.window.document;
  d.querySelector('[data-astra-card]').click();
  await tick(50);
  const sel = d.getElementById('astra-recover');
  assert.ok(sel.closest('div').parentNode.style.display !== 'none', 'el bloque aparece');
  const rRec = d.querySelector('input[name="astra-num"][value="recover"]');
  rRec.checked = true;
  rRec.dispatchEvent(new dom.window.Event('change'));
  assert.equal(d.getElementById('astra-phone').value, '5215500000000');
  assert.equal(d.getElementById('astra-name').value, 'Ventas viejo');
  assert.match(sel.options[0].textContent, /Se puede recuperar hasta el 07\/03\/2031/);
  assert.match(d.querySelector('.astra-md').textContent, /hasta el 07\/03\/2031/);
  assert.doesNotMatch(d.querySelector('.astra-md').textContent, /24 h/);
  assert.match(d.querySelector('.astra-md').textContent, /mismo número \(\+5215500000000\)/);
  [...d.querySelectorAll('.astra-md button')].find((b) => b.textContent === 'Conectar').click();
  await tick(80);
  const b = calls.find((c) => c.key === 'POST /provision').body;
  assert.equal(b.recoverSessionId, 'old1');
  dom.window.close();
});

test('sin números desvinculados no aparece la opción de recuperar', async () => {
  const dom = boot('https://crm.example.com/app/accounts/7/settings/inboxes/new', PAGE, COOKIE);
  await tick();
  mockApi(dom, {
    'GET /inbox/available': () => [200, { inboxes: [] }],
    'GET /inbox/recoverable': () => [200, { numbers: [] }],
  });
  const d = dom.window.document;
  d.querySelector('[data-astra-card]').click();
  await tick(50);
  assert.equal(d.getElementById('astra-recover').closest('div').parentNode.style.display, 'none');
  dom.window.close();
});

// Conversación con un mensaje enviado (azul), una nota privada (ámbar) y uno entrante.
const CONV_PAGE = `<div id="app">
  <div id="message11" class="flex message-bubble-container justify-end" data-message-id="11"><div><div class="right-bubble bg-n-solid-blue" data-bubble-name="text"><div class="overflow-hidden" aria-busy="false">Hola, el precio es 100</div></div></div></div>
  <div id="message12" class="flex message-bubble-container justify-end" data-message-id="12"><div><div class="right-bubble bg-n-solid-amber" data-bubble-name="text"><div class="overflow-hidden">nota interna</div></div></div></div>
  <div id="message13" class="flex message-bubble-container justify-start" data-message-id="13"><div><div class="left-bubble bg-n-slate-4" data-bubble-name="text"><div class="overflow-hidden">gracias</div></div></div></div>
</div>`;

// Simula el menú del mensaje de Chatwoot (se dibuja aparte, en el body).
function openChatwootMenu(dom, messageId) {
  const d = dom.window.document;
  const bubble = d.querySelector(`#message${messageId} [data-bubble-name]`);
  bubble.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true }));
  const wrap = d.createElement('div');
  wrap.innerHTML = '<div class="menu-container"><div class="menu" role="button"><svg></svg><p class="menu-label">Responder a este mensaje</p></div><div class="menu" role="button"><svg></svg><p class="menu-label">Copiar</p></div><div class="menu" role="button"><svg></svg><p class="menu-label">Eliminar</p></div></div>';
  d.body.appendChild(wrap);
  return wrap;
}

test('editar: aparece en el menú de un mensaje enviado y lo edita en WhatsApp', async () => {
  const dom = boot('https://crm.example.com/app/accounts/7/conversations/55', CONV_PAGE, COOKIE);
  await tick();
  const calls = mockApi(dom, { 'POST /message/edit': () => [200, { edited: true }] });
  const d = dom.window.document;
  const menu = openChatwootMenu(dom, 11);
  await tick(30);
  const labels = [...menu.querySelectorAll('.menu-label')].map((x) => x.textContent);
  assert.deepEqual(labels, ['Responder a este mensaje', 'Copiar', 'Editar', 'Eliminar']);
  menu.querySelector('[data-astra-edit]').click();
  await tick(20);
  const ta = d.getElementById('astra-edit-text');
  assert.equal(ta.value, 'Hola, el precio es 100');
  ta.value = 'Hola, el precio es 120';
  [...d.querySelectorAll('.astra-md button')].find((b) => b.textContent === 'Guardar').click();
  await tick(50);
  const b = calls.find((c) => c.key === 'POST /message/edit').body;
  assert.deepEqual(b, { accountId: 7, conversationId: 55, messageId: 11, text: 'Hola, el precio es 120' });
  assert.match(d.querySelector('.astra-md').textContent, /editado en WhatsApp/);
  dom.window.close();
});

test('editar: no aparece en notas privadas ni en mensajes entrantes', async () => {
  const dom = boot('https://crm.example.com/app/accounts/7/conversations/55', CONV_PAGE, COOKIE);
  await tick();
  for (const id of [12, 13]) {
    const menu = openChatwootMenu(dom, id);
    await tick(30);
    assert.equal(menu.querySelector('[data-astra-edit]'), null, `mensaje ${id}`);
    menu.remove();
  }
  dom.window.close();
});

test('editar: si WhatsApp no lo permite, se muestra el motivo', async () => {
  const dom = boot('https://crm.example.com/app/accounts/7/conversations/55', CONV_PAGE, COOKIE);
  await tick();
  mockApi(dom, { 'POST /message/edit': () => [409, { error: 'WhatsApp solo permite editar durante 15 minutos después de enviar.', code: 'too_late' }] });
  const d = dom.window.document;
  const menu = openChatwootMenu(dom, 11);
  await tick(30);
  menu.querySelector('[data-astra-edit]').click();
  await tick(20);
  d.getElementById('astra-edit-text').value = 'otro texto';
  [...d.querySelectorAll('.astra-md button')].find((b) => b.textContent === 'Guardar').click();
  await tick(50);
  assert.match(d.querySelector('.astra-err').textContent, /15 minutos/);
  dom.window.close();
});

test('editar: el texto no trae los encabezados del CRM (celular, autor del grupo)', async () => {
  const page = `<div id="app"><div id="message21" class="flex justify-end" data-message-id="21"><div><div class="right-bubble bg-n-solid-iris" data-bubble-name="text"><div class="overflow-hidden">📱 Enviado desde el celular
José Luis HB (tú):
La API oficial de WhatsApp</div></div></div></div></div>`;
  const dom = boot('https://crm.example.com/app/accounts/7/conversations/55', page, COOKIE);
  await tick();
  const menu = openChatwootMenu(dom, 21);
  await tick(30);
  menu.querySelector('[data-astra-edit]').click();
  await tick(20);
  assert.equal(dom.window.document.getElementById('astra-edit-text').value, 'La API oficial de WhatsApp');
  dom.window.close();
});

test('bandeja desconectada: botón "Reconectar" abre el modal en el paso de método, muestra el QR y al conectar redibuja la tarjeta', async () => {
  const dom = boot('https://crm.example.com/app/accounts/1/settings/inboxes/38/configuration', SETTINGS_PAGE(), COOKIE);
  let connected = false;
  const calls = mockApi(dom, {
    'GET /inbox/settings': () => [200, { ...MANAGED, connected, phone: connected ? '5215550001234' : '' }],
    'POST /inbox/reconnect': () => [201, { provisionId: 'p1' }],
    'GET /provision/p1/status': () => [200, connected ? { state: 'connected', inboxId: 38, accountId: 1, connectedPhone: '5215550001234' } : { state: 'qr', qr: '2@abc,def,ghi', inboxId: 38, accountId: 1 }],
  });
  const d = dom.window.document;
  d.body.appendChild(d.createElement('i'));
  await tick(150);
  let card = d.querySelector('[data-astra-inbox="1/38"]');
  assert.match(card.textContent, /Desconectado/);
  const btn = [...card.querySelectorAll('button')].find((b) => b.textContent === 'Reconectar');
  assert.ok(btn, 'botón Reconectar');
  btn.click();
  await tick(50);
  const md = d.querySelector('.astra-ov .astra-md');
  assert.ok(md, 'abre el modal');
  assert.equal(d.getElementById('astra-name'), null, 'no pide nombre de bandeja');
  assert.match(md.textContent, /Escanear QR/);
  [...md.querySelectorAll('button')].find((b) => b.textContent === 'Reconectar').click();
  await tick(150);
  const post = calls.find((c) => c.key === 'POST /inbox/reconnect').body;
  assert.deepEqual(post, { accountId: 1, inboxId: 38, method: 'qr' });
  assert.ok(d.querySelector('.astra-ov .astra-qr svg'), 'muestra el QR');
  connected = true;
  await tick(3500);
  assert.equal(d.querySelector('.astra-ov'), null, 'el modal se cierra');
  card = d.querySelector('[data-astra-inbox="1/38"]');
  assert.ok(card, 'tarjeta redibujada');
  assert.match(card.textContent, /Conectado · \+5215550001234/);
  assert.ok(![...card.querySelectorAll('button')].some((b) => b.textContent === 'Reconectar'));
});

test('botón "Desconectar": solo conectado, ventana fija, Cancelar no llama, el error se queda dentro y al desconectar redibuja', async () => {
  const dom = boot('https://crm.example.com/app/accounts/1/settings/inboxes/38/configuration', SETTINGS_PAGE(), COOKIE);
  let connected = true;
  let fail = true;
  const calls = mockApi(dom, {
    'GET /inbox/settings': () => [200, { ...MANAGED, connected }],
    'GET /inbox/mcp-keys': () => [200, { endpoint: 'x', max: 1, keys: [] }],
    'POST /inbox/disconnect': () => {
      if (fail) return [502, { error: 'No se pudo completar.' }];
      connected = false;
      return [200, { connected: false }];
    },
  });
  const d = dom.window.document;
  d.body.appendChild(d.createElement('i'));
  await tick(150);
  const button = (root, text) => [...root.querySelectorAll('button')].find((b) => b.textContent === text);
  const card = () => d.querySelector('[data-astra-inbox="1/38"]');
  const posts = () => calls.filter((c) => c.key === 'POST /inbox/disconnect');
  assert.equal(button(card(), 'Reconectar'), undefined);
  button(card(), 'Desconectar').click();
  assert.match(d.querySelector('.astra-ov').textContent, /¿Desconectar este número\?/);
  d.querySelector('.astra-ov').click(); // clic fuera: no cierra
  assert.ok(d.querySelector('.astra-ov'));
  button(d.querySelector('.astra-ov'), 'Cancelar').click();
  assert.equal(d.querySelector('.astra-ov'), null);
  assert.equal(posts().length, 0);
  button(card(), 'Desconectar').click();
  button(d.querySelector('.astra-ov'), 'Desconectar').click();
  await tick(80);
  assert.match(d.querySelector('.astra-ov').textContent, /No se pudo completar\./);
  fail = false;
  button(d.querySelector('.astra-ov'), 'Desconectar').click();
  await tick(200);
  assert.deepEqual(posts().at(-1).body, { accountId: 1, inboxId: 38 });
  assert.equal(d.querySelector('.astra-ov'), null);
  assert.match(card().textContent, /Desconectado/);
  assert.ok(button(card(), 'Reconectar'));
  assert.equal(button(card(), 'Desconectar'), undefined);
  dom.window.close();
});

test('"Reconectar" y el número ya estaba conectado: cierra y redibuja la tarjeta, sin QR', async () => {
  const dom = boot('https://crm.example.com/app/accounts/1/settings/inboxes/38/configuration', SETTINGS_PAGE(), COOKIE);
  let connected = false;
  const calls = mockApi(dom, {
    'GET /inbox/settings': () => [200, { ...MANAGED, connected }],
    'GET /inbox/mcp-keys': () => [200, { endpoint: 'x', max: 1, keys: [] }],
    'POST /inbox/reconnect': () => { connected = true; return [200, { connected: true }]; },
  });
  const d = dom.window.document;
  d.body.appendChild(d.createElement('i'));
  await tick(150);
  const button = (root, text) => [...root.querySelectorAll('button')].find((b) => b.textContent === text);
  button(d.querySelector('[data-astra-inbox="1/38"]'), 'Reconectar').click();
  button(d.querySelector('.astra-ov'), 'Reconectar').click();
  await tick(200);
  assert.equal(d.querySelector('.astra-ov'), null);
  assert.match(d.querySelector('[data-astra-inbox="1/38"]').textContent, /Conectado/);
  assert.ok(!calls.some((c) => c.key.startsWith('GET /provision')));
  dom.window.close();
});

// ---------- T27: número que ya existe, teléfono distinto, conexión rota ----------

async function openFilled(routes) {
  const dom = boot('https://crm.example.com/app/accounts/7/settings/inboxes/new', PAGE, COOKIE);
  await tick();
  const calls = mockApi(dom, { 'GET /inbox/available': () => [200, { inboxes: [] }], 'GET /inbox/recoverable': () => [200, { numbers: [] }], ...routes });
  const d = dom.window.document;
  d.querySelector('[data-astra-card]').click();
  await tick(50);
  d.getElementById('astra-phone').value = '5215512345678';
  const click = (txt) => [...d.querySelectorAll('.astra-md button')].find((b) => b.textContent === txt).click();
  return { dom, d, calls, click };
}

test('número que ya existe sin bandeja: pregunta y "Recuperar" reenvía con esa sesión', async () => {
  let n = 0;
  const { dom, d, calls, click } = await openFilled({
    'POST /provision': () => (n++ === 0
      ? [409, { error: 'Este número ya estuvo conectado y todavía se puede recuperar, con su historial. ¿Quieres recuperarlo?', code: 'number_exists', sessionId: 'old1', connected: false }]
      : [500, { error: 'x' }]),
  });
  click('Conectar');
  await tick(80);
  const box = d.querySelector('.astra-md');
  assert.match(box.textContent, /todavía se puede recuperar, con su historial\. ¿Quieres recuperarlo\?/);
  assert.deepEqual([...box.querySelectorAll('button')].map((b) => b.textContent), ['Cancelar', 'Conectar como nuevo', 'Recuperar']);
  click('Recuperar');
  await tick(80);
  const posts = calls.filter((c) => c.key === 'POST /provision');
  assert.equal(posts.length, 2);
  assert.equal(posts[1].body.recoverSessionId, 'old1');
  assert.equal(posts[1].body.phone, '5215512345678');
  dom.window.close();
});

test('número que ya existe sin bandeja: "Conectar como nuevo" reenvía con asNew y sin recuperar', async () => {
  let n = 0;
  const { dom, calls, click } = await openFilled({
    'POST /provision': () => (n++ === 0 ? [409, { error: 'x', code: 'number_exists', sessionId: 'old1' }] : [500, { error: 'x' }]),
  });
  click('Conectar');
  await tick(80);
  click('Conectar como nuevo');
  await tick(80);
  const b = calls.filter((c) => c.key === 'POST /provision')[1].body;
  assert.equal(b.asNew, true);
  assert.equal(b.recoverSessionId, undefined);
  dom.window.close();
});

test('número ya conectado en una bandeja de la cuenta u otra cuenta: mensaje claro', async () => {
  const a = await openFilled({ 'POST /provision': () => [409, { error: 'Este número ya está conectado en la bandeja «Soporte».', code: 'number_in_inbox', inboxId: 55, inboxName: 'Soporte' }] });
  a.click('Conectar');
  await tick(80);
  assert.match(a.d.querySelector('.astra-md').textContent, /ya está conectado en la bandeja «Soporte»/);
  assert.ok([...a.d.querySelectorAll('.astra-md button')].some((b) => b.textContent === 'Ir a esa bandeja'));
  a.dom.window.close();
  const o = await openFilled({ 'POST /provision': () => [409, { error: 'Este número ya está conectado en otra cuenta. Desconéctalo allí primero.', code: 'number_other_account' }] });
  o.click('Conectar');
  await tick(80);
  assert.match(o.d.querySelector('.astra-md').textContent, /ya está conectado en otra cuenta\. Desconéctalo allí primero\./);
  o.dom.window.close();
});

test('el número escaneado no coincide: se muestra el aviso con el número escaneado', async () => {
  const { dom, d, click } = await openFilled({
    'POST /provision': () => [201, { provisionId: 'p1' }],
    'GET /provision/p1/status': () => [200, { state: 'mismatch', scannedPhone: '5219999999999' }],
  });
  click('Conectar');
  await tick(150);
  assert.match(d.querySelector('.astra-md').textContent, /El número escaneado \(\+5219999999999\) no coincide con el que escribiste\./);
  dom.window.close();
});

test('tarjeta de la bandeja: con problem muestra el aviso de conexión rota y sin él no', async () => {
  for (const problem of [true, false]) {
    const dom = boot('https://crm.example.com/app/accounts/1/settings/inboxes/38/configuration', SETTINGS_PAGE(), COOKIE);
    mockApi(dom, { 'GET /inbox/settings': () => [200, { ...MANAGED, problem }], 'GET /inbox/mcp-keys': () => [200, { endpoint: 'x', max: 1, keys: [] }] });
    const d = dom.window.document;
    d.body.appendChild(d.createElement('i'));
    await tick(200);
    const card = d.querySelector('[data-astra-inbox="1/38"]');
    assert.ok(card);
    assert.equal(/Hay un problema con la conexión de este número\. Contacta a soporte\./.test(card.textContent), problem);
    dom.window.close();
  }
});

test('reconectar con QR y otro teléfono: el aviso nombra el número de la bandeja', async () => {
  const { dom, d, click } = await openFilled({
    'POST /provision': () => [201, { provisionId: 'p1' }],
    'GET /provision/p1/status': () => [200, { state: 'mismatch', scannedPhone: '5219999999999', expectedPhone: '5215512345678' }],
  });
  click('Conectar');
  await tick(150);
  assert.match(d.querySelector('.astra-md').textContent, /El número escaneado \(\+5219999999999\) no es el de esta bandeja \(\+5215512345678\)\. Si quieres usar otro número, elige "Código de 8 caracteres"\./);
  dom.window.close();
});

// ---------- avance de las conversaciones ----------
async function importCard(reply, { connected = true } = {}) {
  const dom = boot('https://crm.example.com/app/accounts/1/settings/inboxes/38/configuration', SETTINGS_PAGE(), COOKIE);
  const real = dom.window.setTimeout.bind(dom.window);
  dom.window.setTimeout = (fn, ms) => real(fn, ms === 10000 ? 20 : ms); // acelera los 10 s
  const calls = mockApi(dom, {
    'GET /inbox/settings': () => [200, { ...MANAGED, connected }],
    'GET /inbox/mcp-keys': () => [200, { endpoint: 'x', max: 1, keys: [] }],
    'GET /inbox/import-status': reply,
  });
  const d = dom.window.document;
  d.body.appendChild(d.createElement('i'));
  await tick(150);
  const box = d.querySelector('[data-astra-import]');
  const polls = () => calls.filter((c) => c.key === 'GET /inbox/import-status').length;
  return { dom, d, box, polls, shown: () => box.style.display !== 'none' };
}
const imp = (state, conversations, finishedAt = null) => () => [200, { state, conversations, finishedAt }];

test('avance: cada estado con su texto, singular y ceros', async () => {
  const now = Date.now();
  const NOTE = /Entran como resueltas, para no llenarte la bandeja\./;
  const cases = [
    [imp('waiting', 0), [/Esperando tus conversaciones…/, /Déjalo encendido y con internet\./, /sigue sola/], [NOTE]],
    [imp('running', 85), [/Llegando tus conversaciones…/, /85 hasta ahora/, NOTE, /sigue sola/], []],
    [imp('running', 0), [/Llegando/], [/hasta ahora/]],
    [imp('done', 212, now), [/✓Llegaron 212 conversacioneshoy, \d\d:\d\d/, NOTE], [/sigue sola/]],
    [imp('done', 1, now - 2 * 86400000), [/Llegó 1 conversación\d/], [/hoy/]],
    [imp('done', 0, now), [/No llegaron conversaciones anteriores\.Los mensajes nuevos entran normal\./], [NOTE, /✓/]],
    [imp('interrupted', 85, now), [/Se cortó la llegada de tus conversaciones\./, /Llegaron 85 y pueden faltar otras\./, /contacta a soporte/], [NOTE, /Reconectar/]],
    [imp('interrupted', 1, now), [/Llegó 1 y pueden faltar otras\./], []],
    [imp('interrupted', 0, now), [/Pueden faltar conversaciones\. Los mensajes/], [/Llegaron 0/]],
  ];
  for (const [reply, yes, no] of cases) {
    const c = await importCard(reply);
    const label = JSON.stringify(reply()[1]);
    assert.ok(c.shown(), label);
    assert.equal(c.box.getAttribute('role'), 'status');
    for (const re of yes) assert.match(c.box.textContent, re, label);
    for (const re of no) assert.doesNotMatch(c.box.textContent, re, label);
    c.dom.window.close();
  }
});

test('avance: nada con none, pasados 7 días, sin la ruta o esperando desconectado', async () => {
  const old = Date.now() - 8 * 86400000;
  for (const [reply, opts] of [
    [imp('none', 0)], [imp('done', 5, old)], [imp('interrupted', 5, old)], [imp('done', 5)],
    [() => [404, { error: 'no' }]], [imp('waiting', 0), { connected: false }],
  ]) {
    const c = await importCard(reply, opts);
    assert.equal(c.shown(), false, JSON.stringify(reply()));
    assert.equal(c.box.textContent, '');
    c.dom.window.close();
  }
});

test('avance: consulta mientras llegan, aguanta un fallo y para al terminar', async (t) => {
  let reply = imp('running', 3);
  const c = await importCard(() => reply());
  t.after(() => c.dom.window.close()); // si algo falla, la consulta no deja el proceso abierto
  await tick(300);
  assert.ok(c.polls() > 2);
  const title = c.box.firstChild;
  reply = imp('running', 7);
  await tick(80);
  assert.match(c.box.textContent, /7 hasta ahora/);
  assert.equal(c.box.firstChild, title, 'solo cambia el número: el lector de pantalla no repite');
  reply = () => [502, { error: 'x' }];
  await tick(80);
  assert.match(c.box.textContent, /7 hasta ahora/);
  reply = imp('done', 9, Date.now());
  await tick(80);
  const n = c.polls();
  await tick(100);
  assert.equal(c.polls(), n, 'terminado: no consulta más');
  assert.match(c.box.textContent, /Llegaron 9/);
});

test('avance: para con la pestaña oculta y al salir de la bandeja', async (t) => {
  const c = await importCard(imp('running', 3));
  t.after(() => c.dom.window.close());
  await tick(200); // que ya esté consultando antes de ocultar
  let hidden = true;
  Object.defineProperty(c.d, 'hidden', { get: () => hidden });
  const toggle = () => c.d.dispatchEvent(new c.dom.window.Event('visibilitychange'));
  toggle();
  await tick(60);
  let n = c.polls();
  await tick(100);
  assert.equal(c.polls(), n, 'oculta');
  hidden = false;
  toggle();
  assert.equal(c.polls(), n + 1, 'al volver consulta enseguida');
  c.dom.window.history.pushState({}, '', '/app/accounts/1/dashboard');
  await tick(100);
  n = c.polls();
  await tick(100);
  assert.equal(c.polls(), n, 'sin tarjeta no consulta');
});

// ---------- etiquetas de WhatsApp Business ----------
async function labelsCard(reply, { connected = true, start } = {}) {
  const dom = boot('https://crm.example.com/app/accounts/1/settings/inboxes/38/configuration', SETTINGS_PAGE(), COOKIE);
  const real = dom.window.setTimeout.bind(dom.window);
  dom.window.setTimeout = (fn, ms) => real(fn, ms === 5000 ? 20 : ms); // acelera los 5 s
  const calls = mockApi(dom, {
    'GET /inbox/settings': () => [200, { ...MANAGED, connected }],
    'GET /inbox/mcp-keys': () => [200, { endpoint: 'x', max: 1, keys: [] }],
    'GET /inbox/import-status': () => [200, { state: 'none' }],
    'GET /inbox/labels-sync': reply,
    'POST /inbox/labels-sync': start || (() => [202, { started: true }]),
  });
  const d = dom.window.document;
  d.body.appendChild(d.createElement('i'));
  await tick(150);
  const section = d.querySelector('[data-astra-labels]');
  const btn = [...section.querySelectorAll('button')].find((b) => b.textContent === 'Sincronizar etiquetas');
  const count = (key) => calls.filter((c) => c.key === key).length;
  return { dom, d, section, btn, calls, count, shown: () => section.style.display !== 'none' };
}
const lab = (state, extra = {}) => () => [200, { state, stage: 'labels', labels: null, done: 0, total: 0, existing: 0, created: 0, conversationsLabeled: 0, withoutPhone: 0, finishedAt: null, reason: '', ...extra }];

test('etiquetas: cada estado pinta lo suyo y el botón apagado no llama', async () => {
  const cases = [
    { reply: lab('ready'), off: false, yes: [/Si un contacto no existe, lo crea\./, /«cliente_vip»/], no: [/Listo|Sincronizando|Primero/] },
    { reply: lab('waiting_import'), off: true, yes: [/Primero tienen que terminar de llegar tus conversaciones\./], no: [] },
    { reply: lab('offline'), off: true, yes: [/Primero reconecta el número\./], no: [] },
    { reply: lab('ready'), connected: false, off: true, yes: [/Primero reconecta el número\./], no: [] },
    { reply: lab('running'), off: true, yes: [/Sincronizando…/, /1\. Lista de etiquetas/, /sigue sola/], no: [/ de \d/] },
    { reply: lab('running', { stage: 'contacts', labels: 6, done: 120, total: 340 }), connected: false, off: true, yes: [/6 etiquetas/, /120 de 340/], no: [/reconecta/] },
    { reply: lab('done', { labels: 6, existing: 250, created: 90, conversationsLabeled: 245, withoutPhone: 1, finishedAt: Date.now() }), off: false,
      yes: [/Listo ✓/, /340 contactos con sus etiquetas: 250 ya estaban y 90 son nuevos\./, /También se etiquetaron 245 conversaciones\./, /1 chat quedó fuera: WhatsApp no nos dio su número\./, /Última vez: hoy, \d\d:\d\d\. Si etiquetas más chats/], no: [] },
    { reply: lab('done', { labels: 1, existing: 0, created: 1, conversationsLabeled: 1, withoutPhone: 2 }), off: false,
      yes: [/1 contacto con sus etiquetas: es nuevo\./, /También se etiquetó 1 conversación\./, /2 chats quedaron fuera/], no: [/Última vez|undefined/] },
    { reply: lab('done', { labels: 2, existing: 1, created: 0 }), off: false, yes: [/1 contacto con sus etiquetas: ya estaba\./], no: [/También|fuera/] },
    { reply: lab('done', { labels: 2 }), off: false, yes: [/0 contactos con sus etiquetas\./], no: [/ya esta|nuevo\./, /También/] },
    { reply: lab('done', { labels: 0 }), off: false, yes: [/No encontramos etiquetas ni listas en este número\. ¿Es WhatsApp Business\?/], no: [/Listo|contactos con/] },
    { reply: () => [200, { state: 'done' }], off: false, yes: [/0 contactos/], no: [/undefined|NaN|No encontramos/] },
    { reply: lab('failed', { reason: '<img src=x onerror=alert(1)>' }), off: false, yes: [/<img src=x/], no: [] },
    { reply: lab('failed'), off: false, yes: [/No se pudieron sincronizar las etiquetas\. Inténtalo de nuevo\./], no: [] },
  ];
  for (const k of cases) {
    const c = await labelsCard(k.reply, { connected: k.connected !== false });
    const label = JSON.stringify(k.reply()[1]);
    assert.ok(c.shown(), label);
    for (const re of k.yes) assert.match(c.section.textContent, re, label);
    for (const re of k.no) assert.doesNotMatch(c.section.textContent, re, label);
    assert.equal(c.btn.disabled, k.off, label);
    assert.equal(c.section.querySelector('img'), null, 'el motivo es texto');
    if (k.off) {
      c.btn.click();
      assert.equal(c.d.querySelector('.astra-ov'), null, label);
    }
    c.dom.window.close();
  }
});

test('etiquetas: nada nuevo y contactos que fallaron', async () => {
  const done = (extra) => lab('done', { labels: 2, existing: 7, conversationsLabeled: 7, ...extra });
  const none = /No había etiquetas nuevas que añadir\./;
  const also = /También se etiquetaron 7 conversaciones\./;
  const cases = [
    { extra: { updated: 0 }, yes: [none, /Listo ✓/], no: [also, /no se pud/], icon: '✓' },
    { extra: { updated: 3 }, yes: [also, /Listo ✓/], no: [none], icon: '✓' },
    { extra: {}, yes: [also, /Listo ✓/], no: [none], icon: '✓' }, // CallFull anterior: sin updated
    { extra: { updated: null }, yes: [also], no: [none], icon: '✓' },
    { extra: { updated: 0, failed: 20 }, yes: [/20 contactos no se pudieron etiquetar\. Vuelve a tocar el botón\./], no: [also, none, /Listo/], icon: '⚠' },
    { extra: { updated: 5, failed: 1 }, yes: [also, /1 contacto no se pudo etiquetar\. Vuelve a tocar el botón\./], no: [/Listo/], icon: '⚠' },
    { extra: { failed: 20 }, yes: [also, /20 contactos no se pudieron/], no: [none, /Listo/], icon: '⚠' }, // CallFull anterior
    // fallaron todos: solo el aviso, sin «0 contactos»
    { extra: { existing: 0, conversationsLabeled: 0, updated: 0, failed: 7 }, yes: [/⚠7 contactos no se pudieron etiquetar\./], no: [/con sus etiquetas/, also, none, /Listo/], icon: '⚠' },
    { extra: { existing: 0, conversationsLabeled: 0, failed: 1 }, yes: [/⚠1 contacto no se pudo etiquetar\./], no: [/con sus etiquetas/, /Listo/], icon: '⚠' },
  ];
  for (const k of cases) {
    const c = await labelsCard(done(k.extra));
    const label = JSON.stringify(k.extra);
    for (const re of k.yes) assert.match(c.section.textContent, re, label);
    for (const re of k.no) assert.doesNotMatch(c.section.textContent, re, label);
    assert.equal(c.section.querySelector('.astra-imp-head>span, .astra-imp .astra-alert-i').textContent, k.icon, label);
    assert.equal(c.btn.disabled, false, label);
    c.dom.window.close();
  }
});

test('etiquetas: el globo ⓘ abre con clic y cierra con otro clic, fuera o Escape', async (t) => {
  const c = await labelsCard(lab('ready'));
  t.after(() => c.dom.window.close());
  const win = c.dom.window;
  const info = c.section.querySelector('h3 button');
  const tip = c.d.getElementById(info.getAttribute('aria-controls'));
  const shown = () => win.getComputedStyle(tip).display !== 'none';
  const down = (node) => node.dispatchEvent(new win.Event('pointerdown', { bubbles: true }));
  const key = (k) => info.dispatchEvent(new win.KeyboardEvent('keydown', { key: k, bubbles: true }));
  assert.equal(info.type, 'button');
  assert.equal(shown(), false);

  info.click();
  assert.equal(info.getAttribute('aria-expanded'), 'true');
  assert.equal(shown(), true);
  down(tip);
  tip.click();
  key('Tab');
  assert.equal(shown(), true, 'tocar dentro u otra tecla no lo cierra');
  down(info);
  info.click();
  assert.equal(shown(), false);

  for (const close of [() => down(c.d.body), () => c.d.body.click(), () => key('Escape')]) {
    info.click();
    close();
    assert.equal(info.getAttribute('aria-expanded'), 'false');
    assert.equal(shown(), false);
  }

  let escapes = 0;
  c.d.body.addEventListener('keydown', () => { escapes += 1; });
  info.click();
  key('Escape');
  assert.equal(escapes, 0, 'Escape no llega al CRM con el globo abierto');
  key('Escape');
  assert.equal(escapes, 1, 'cerrado, no lo retiene');
});

test('etiquetas: sin la ruta en CallFull la sección no sale', async () => {
  for (const reply of [lab('none'), () => [404, { error: 'no' }]]) {
    const c = await labelsCard(reply);
    assert.equal(c.shown(), false);
    await tick(100);
    assert.equal(c.count('GET /inbox/labels-sync'), 1, 'no insiste');
    c.dom.window.close();
  }
});

test('etiquetas: la ventana avisa, no se cierra fuera, confirma una vez y sigue hasta terminar', async (t) => {
  let reply = lab('ready');
  const c = await labelsCard(() => reply(), { start: () => { reply = lab('running', { stage: 'contacts', labels: 6, done: 1, total: 3 }); return [202, {}]; } });
  t.after(() => c.dom.window.close());
  const button = (root, text) => [...root.querySelectorAll('button')].find((b) => b.textContent === text);
  c.btn.click();
  const ov = () => c.d.querySelector('.astra-ov');
  assert.match(ov().querySelector('.astra-alert').textContent, /Tus automatizaciones pueden volver a iniciarse.*«Conversación actualizada».*desactívalas primero\./);
  ov().click();
  button(ov(), 'Cancelar').click();
  assert.equal(c.count('POST /inbox/labels-sync'), 0);
  c.btn.click();
  const yes = button(ov(), 'Sincronizar etiquetas');
  yes.click();
  yes.click();
  await tick(150);
  assert.deepEqual(c.calls.filter((x) => x.key === 'POST /inbox/labels-sync').map((x) => x.body), [{ accountId: 1, inboxId: 38 }]);
  assert.equal(ov(), null);
  assert.match(c.section.textContent, /1 de 3/);
  reply = lab('done', { labels: 6, existing: 3 });
  await tick(100);
  const n = c.count('GET /inbox/labels-sync');
  await tick(100);
  assert.equal(c.count('GET /inbox/labels-sync'), n, 'terminado: no consulta más');
  assert.match(c.section.textContent, /3 contactos con sus etiquetas/);
});

test('etiquetas: el rechazo se ve en la ventana; 409 apaga el botón, otro fallo deja reintentar', async () => {
  for (const [status, off] of [[409, true], [502, false]]) {
    const c = await labelsCard(lab('ready'), { start: () => [status, { error: 'Motivo claro' }] });
    c.btn.click();
    const yes = [...c.d.querySelectorAll('.astra-ov button')].find((b) => b.textContent === 'Sincronizar etiquetas');
    yes.click();
    await tick(100);
    assert.match(c.d.querySelector('.astra-ov .astra-err').textContent, /Motivo claro/);
    assert.equal(yes.disabled, off);
    c.dom.window.close();
  }
});

test('etiquetas: para de consultar al salir de la bandeja', async (t) => {
  const c = await labelsCard(lab('running'));
  t.after(() => c.dom.window.close());
  await tick(200);
  c.dom.window.history.pushState({}, '', '/app/accounts/1/dashboard');
  await tick(100);
  const n = c.count('GET /inbox/labels-sync');
  await tick(100);
  assert.equal(c.count('GET /inbox/labels-sync'), n);
});

test('ajustes de bandeja: la casilla de importar dice qué pasa al reconectar', async () => {
  const dom = boot('https://crm.example.com/app/accounts/1/settings/inboxes/38/configuration', SETTINGS_PAGE(), COOKIE);
  mockApi(dom, { 'GET /inbox/settings': () => [200, MANAGED], 'GET /inbox/mcp-keys': () => [200, { endpoint: 'x', max: 1, keys: [] }] });
  const d = dom.window.document;
  d.body.appendChild(d.createElement('i'));
  await tick(400);
  assert.match(d.querySelector('[data-astra-inbox="1/38"]').textContent,
    /Se usa al vincular el número por primera vez\. Si lo reconectas, entran solo los mensajes que faltan desde la última conexión\./);
  dom.window.close();
});
