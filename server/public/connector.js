/*!
 * connector.js — Tarjeta "WhatsApp + Llamadas" para Chatwoot (Dashboard Scripts)
 * JS puro, sin dependencias. Incluye un generador de códigos QR mínimo embebido.
 *
 * Uso:
 *   <script src="https://provision.example.com/connector.js"
 *           data-provisioner="https://provision.example.com"></script>
 */
(function () {
  'use strict';

  // ======================================================================
  //  Generador QR (modo byte, corrección L, versiones 1–40)
  // ======================================================================
  var ECC_PER_BLOCK_L = [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30];
  var NUM_BLOCKS_L = [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25];

  function utf8Bytes(str) {
    var out = [];
    var s = unescape(encodeURIComponent(str));
    for (var i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
    return out;
  }
  function rawModules(ver) {
    var r = (16 * ver + 128) * ver + 64;
    if (ver >= 2) {
      var n = Math.floor(ver / 7) + 2;
      r -= (25 * n - 10) * n - 55;
      if (ver >= 7) r -= 36;
    }
    return r;
  }
  function dataCodewords(ver) {
    return Math.floor(rawModules(ver) / 8) - ECC_PER_BLOCK_L[ver] * NUM_BLOCKS_L[ver];
  }
  function gfMul(x, y) {
    var z = 0;
    for (var i = 7; i >= 0; i--) {
      z = (z << 1) ^ ((z >>> 7) * 0x11d);
      z ^= ((y >>> i) & 1) * x;
    }
    return z;
  }
  function rsDivisor(deg) {
    var r = [], i, j;
    for (i = 0; i < deg; i++) r.push(0);
    r[deg - 1] = 1;
    var root = 1;
    for (i = 0; i < deg; i++) {
      for (j = 0; j < deg; j++) {
        r[j] = gfMul(r[j], root);
        if (j + 1 < deg) r[j] ^= r[j + 1];
      }
      root = gfMul(root, 2);
    }
    return r;
  }
  function rsRemainder(data, div) {
    var r = div.map(function () { return 0; });
    data.forEach(function (b) {
      var f = b ^ r.shift();
      r.push(0);
      div.forEach(function (c, i) { r[i] ^= gfMul(c, f); });
    });
    return r;
  }
  function bit(x, i) { return ((x >>> i) & 1) !== 0; }

  /** Devuelve una matriz booleana (true = módulo oscuro). */
  function qrEncode(text) {
    var bytes = utf8Bytes(text), ver, ccBits;
    for (ver = 1; ver <= 40; ver++) {
      ccBits = ver <= 9 ? 8 : 16;
      if (Math.ceil((4 + ccBits + bytes.length * 8) / 8) <= dataCodewords(ver)) break;
    }
    if (ver > 40) throw new Error('Texto demasiado largo para el QR');
    var cap = dataCodewords(ver);

    var bits = [];
    function put(val, len) { for (var i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); }
    put(4, 4); put(bytes.length, ccBits);
    bytes.forEach(function (b) { put(b, 8); });
    put(0, Math.min(4, cap * 8 - bits.length));
    while (bits.length % 8) bits.push(0);
    for (var pad = 0xec; bits.length < cap * 8; pad ^= 0xec ^ 0x11) put(pad, 8);
    var data = [];
    for (var i = 0; i < bits.length; i += 8) {
      var v = 0;
      for (var k = 0; k < 8; k++) v = (v << 1) | bits[i + k];
      data.push(v);
    }

    // bloques + Reed-Solomon + entrelazado
    var nb = NUM_BLOCKS_L[ver], eccLen = ECC_PER_BLOCK_L[ver];
    var rawCw = Math.floor(rawModules(ver) / 8);
    var shortNum = nb - (rawCw % nb), shortLen = Math.floor(rawCw / nb);
    var blocks = [], div = rsDivisor(eccLen), pos = 0;
    for (var b = 0; b < nb; b++) {
      var dat = data.slice(pos, pos + shortLen - eccLen + (b < shortNum ? 0 : 1));
      pos += dat.length;
      var ecc = rsRemainder(dat, div);
      if (b < shortNum) dat.push(0);
      blocks.push(dat.concat(ecc));
    }
    var all = [];
    for (var x = 0; x < blocks[0].length; x++) {
      for (var y = 0; y < nb; y++) {
        if (x !== shortLen - eccLen || y >= shortNum) all.push(blocks[y][x]);
      }
    }

    // matriz
    var size = ver * 4 + 17, m = [], fn = [], r, c;
    for (r = 0; r < size; r++) { m.push(new Array(size).fill(false)); fn.push(new Array(size).fill(false)); }
    function setFn(px, py, dark) { m[py][px] = dark; fn[py][px] = true; }

    for (i = 0; i < size; i++) { setFn(6, i, i % 2 === 0); setFn(i, 6, i % 2 === 0); }
    function finder(cx, cy) {
      for (var dy = -4; dy <= 4; dy++) for (var dx = -4; dx <= 4; dx++) {
        var d = Math.max(Math.abs(dx), Math.abs(dy)), xx = cx + dx, yy = cy + dy;
        if (xx >= 0 && xx < size && yy >= 0 && yy < size) setFn(xx, yy, d !== 2 && d !== 4);
      }
    }
    finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
    var align = [];
    if (ver > 1) {
      var na = Math.floor(ver / 7) + 2;
      var step = ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (na * 2 - 2)) * 2;
      align = [6];
      for (var p = size - 7; align.length < na; p -= step) align.splice(1, 0, p);
    }
    align.forEach(function (ay, ii) {
      align.forEach(function (ax, jj) {
        if ((ii === 0 && jj === 0) || (ii === 0 && jj === align.length - 1) || (ii === align.length - 1 && jj === 0)) return;
        for (var dy = -2; dy <= 2; dy++) for (var dx = -2; dx <= 2; dx++) setFn(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      });
    });

    function formatBits(mask) {
      var d = (1 << 3) | mask, rem = d; // nivel L = 01
      for (var q = 0; q < 10; q++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      var fb = ((d << 10) | rem) ^ 0x5412, q2;
      for (q2 = 0; q2 <= 5; q2++) setFn(8, q2, bit(fb, q2));
      setFn(8, 7, bit(fb, 6)); setFn(8, 8, bit(fb, 7)); setFn(7, 8, bit(fb, 8));
      for (q2 = 9; q2 < 15; q2++) setFn(14 - q2, 8, bit(fb, q2));
      for (q2 = 0; q2 < 8; q2++) setFn(size - 1 - q2, 8, bit(fb, q2));
      for (q2 = 8; q2 < 15; q2++) setFn(8, size - 15 + q2, bit(fb, q2));
      setFn(8, size - 8, true);
    }
    formatBits(0);
    if (ver >= 7) {
      var rm = ver;
      for (i = 0; i < 12; i++) rm = (rm << 1) ^ ((rm >>> 11) * 0x1f25);
      var vb = (ver << 12) | rm;
      for (i = 0; i < 18; i++) {
        var a = size - 11 + (i % 3), bb = Math.floor(i / 3);
        setFn(a, bb, bit(vb, i)); setFn(bb, a, bit(vb, i));
      }
    }

    // datos en zigzag
    var di = 0;
    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (var vert = 0; vert < size; vert++) {
        for (var j = 0; j < 2; j++) {
          var cx = right - j, up = ((right + 1) & 2) === 0, cy = up ? size - 1 - vert : vert;
          if (!fn[cy][cx] && di < all.length * 8) { m[cy][cx] = bit(all[di >>> 3], 7 - (di & 7)); di++; }
        }
      }
    }

    function applyMask(mask) {
      for (var yy = 0; yy < size; yy++) for (var xx = 0; xx < size; xx++) {
        var inv;
        switch (mask) {
          case 0: inv = (xx + yy) % 2 === 0; break;
          case 1: inv = yy % 2 === 0; break;
          case 2: inv = xx % 3 === 0; break;
          case 3: inv = (xx + yy) % 3 === 0; break;
          case 4: inv = (Math.floor(xx / 3) + Math.floor(yy / 2)) % 2 === 0; break;
          case 5: inv = (xx * yy) % 2 + (xx * yy) % 3 === 0; break;
          case 6: inv = ((xx * yy) % 2 + (xx * yy) % 3) % 2 === 0; break;
          default: inv = ((xx + yy) % 2 + (xx * yy) % 3) % 2 === 0;
        }
        if (!fn[yy][xx] && inv) m[yy][xx] = !m[yy][xx];
      }
    }
    function penalty() {
      var score = 0, line, n, run, t, dark = 0, yy, xx, ii;
      var P1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0], P2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
      function scan(get) {
        line = [];
        for (ii = 0; ii < size; ii++) line.push(get(ii) ? 1 : 0);
        run = 1;
        for (ii = 1; ii <= size; ii++) {
          if (ii < size && line[ii] === line[ii - 1]) run++;
          else { if (run >= 5) score += 3 + run - 5; run = 1; }
        }
        for (ii = 0; ii + 11 <= size; ii++) {
          var s1 = true, s2 = true;
          for (t = 0; t < 11; t++) { if (line[ii + t] !== P1[t]) s1 = false; if (line[ii + t] !== P2[t]) s2 = false; }
          if (s1) score += 40;
          if (s2) score += 40;
        }
      }
      for (yy = 0; yy < size; yy++) { (function (row) { scan(function (k) { return m[row][k]; }); })(yy); }
      for (xx = 0; xx < size; xx++) { (function (col) { scan(function (k) { return m[k][col]; }); })(xx); }
      for (yy = 0; yy < size - 1; yy++) for (xx = 0; xx < size - 1; xx++) {
        if (m[yy][xx] === m[yy][xx + 1] && m[yy][xx] === m[yy + 1][xx] && m[yy][xx] === m[yy + 1][xx + 1]) score += 3;
      }
      for (yy = 0; yy < size; yy++) for (xx = 0; xx < size; xx++) if (m[yy][xx]) dark++;
      n = size * size;
      score += Math.floor(Math.abs(dark * 100 / n - 50) / 5) * 10;
      return score;
    }
    var best = 0, bestScore = Infinity;
    for (var mk = 0; mk < 8; mk++) {
      applyMask(mk); formatBits(mk);
      var sc = penalty();
      if (sc < bestScore) { bestScore = sc; best = mk; }
      applyMask(mk);
    }
    applyMask(best); formatBits(best);
    return m;
  }

  function qrToSvg(text, px) {
    var m = qrEncode(text), n = m.length, border = 4, d = '';
    for (var y = 0; y < n; y++) for (var x = 0; x < n; x++) {
      if (m[y][x]) d += 'M' + (x + border) + ',' + (y + border) + 'h1v1h-1z';
    }
    var tot = n + border * 2;
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + tot + ' ' + tot + '" width="' + px + '" height="' + px +
      '" shape-rendering="crispEdges" role="img" aria-label="Código QR de WhatsApp"><rect width="100%" height="100%" fill="#fff"/><path d="' + d + '" fill="#000"/></svg>';
  }

  // Hook para pruebas unitarias (no hace nada en producción)
  if (typeof window !== 'undefined' && window.__ASTRA_CONNECTOR_TEST__) {
    window.__astraQR = { qrEncode: qrEncode, qrToSvg: qrToSvg };
    return;
  }

  // ======================================================================
  //  Conector
  // ======================================================================
  var script = document.currentScript;
  var PROV = '';
  try {
    PROV = (script && script.getAttribute('data-provisioner')) || (script && new URL(script.src).origin) || '';
  } catch (e) { PROV = ''; }
  PROV = PROV.replace(/\/+$/, '');
  if (!PROV || window.__astraConnectorLoaded) return;
  window.__astraConnectorLoaded = true;

  var PATH_RE = /^\/app\/accounts\/(\d+)\/settings\/inboxes\/new\/?$/;
  var POLL_MS = 2000;
  var CARD_ATTR = 'data-astra-card';
  var DEVICE_BOT_LABEL = 'WhatsApp (celular)';
  var DEVICE_MODES = [
    { value: 'open', label: 'Como mensaje, y la conversación se abre (recomendado)',
      hint: 'Aparece como mensaje de "' + DEVICE_BOT_LABEL + '". Si Captain estaba atendiendo, la conversación pasa a abierta y Captain deja de responder: ahora la atiende una persona.' },
    { value: 'keep', label: 'Como mensaje, sin cambiar el estado',
      hint: 'Aparece como mensaje, pero la conversación sigue como estaba. Si Captain estaba atendiendo, seguirá respondiendo aunque tú ya hayas escrito; ábrela a mano para tomar el control.' },
    { value: 'note', label: 'Como nota privada',
      hint: 'Solo la ve tu equipo (nota amarilla). La conversación sigue como estaba y Captain sigue respondiendo.' }
  ];
  var DELETE_MODES = [
    { value: 'note', label: 'Conservarlo con una nota "El contacto eliminó este mensaje" (recomendado)' },
    { value: 'delete', label: 'Eliminarlo también en el CRM' }
  ];
  var DELETE_HINT = 'Lo que tú eliminas para todos (en el celular o en el CRM) se elimina en ambos lados. WhatsApp solo permite eliminar durante unos 2 días.';
  var CONV_MODES = [
    { value: 'open', label: 'Abiertas: las atiende tu equipo (recomendado sin Captain)' },
    { value: 'pending', label: 'Pendientes: las atiende primero el Captain' }
  ];
  var ARCHIVE_MODES = [
    { value: 'off', label: 'No sincronizar' },
    { value: 'resolved', label: 'La conversación se resuelve' },
    { value: 'pending', label: 'La conversación queda pendiente' }
  ];
  var ARCHIVE_HINT = 'Funciona en los dos sentidos: resolver en el CRM archiva el chat en WhatsApp. Desarchivar en WhatsApp o reabrir en el CRM vuelve a abrirlo en ambos lados.';
  var CONV_HINT = 'Usa "Pendientes" solo si conectaste un asistente de Captain a esta bandeja; si no, nadie las verá como abiertas. Cuando el Captain transfiere la conversación o escribes desde el celular, pasa a abierta. El historial importado siempre entra como resuelto.';
  var ADS_HINT = 'Guarda en cada conversación el anuncio por el que llegó el contacto (título, texto, enlace e ID), para que tu asistente de IA y tu equipo lo vean.';
  var META_TITLE = 'Integración Meta Ads';
  var ADS_LABEL = 'Recibir datos de anuncios de Meta';
  var READ_HINT = 'Marca como leído todo lo que llega, aunque nadie lo haya visto. Si lo dejas apagado, los mensajes se marcan como leídos cuando alguien responde desde el CRM.';
  var ONLINE_HINT = 'El número aparece "en línea" todo el tiempo. Ojo: mientras está encendido, el celular deja de recibir notificaciones de WhatsApp.';
  var GROUPS_LABEL = 'Sincronizar grupos';
  var GROUPS_HINT = 'Los mensajes de tus grupos de WhatsApp aparecen en el CRM: una conversación por grupo, con el nombre de quien escribe. Siempre entran abiertas y Captain no contesta en ellas.';
  var MIRROR_HINT ='Aparecen como notas privadas, para que tu equipo vea lo que envían tus automatizaciones sin abrir conversaciones pendientes.';

  var CSS = [
    '.astra-ov{position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:16px;font-family:inherit}',
    '.astra-md{--a-bg:#fff;--a-fg:#1c2024;--a-mut:#60646c;--a-bd:#e0e1e6;--a-in:#fff;--a-ac:#2781f6;--a-err:#d6409f;--a-soft:#f0f0f3;',
    'background:var(--a-bg);color:var(--a-fg);border:1px solid var(--a-bd);border-radius:16px;width:100%;max-width:440px;max-height:92vh;overflow:auto;padding:24px;box-shadow:0 20px 50px rgba(0,0,0,.35);font-size:14px;line-height:1.45}',
    '.astra-md.astra-dark{--a-bg:#212225;--a-fg:#edeef0;--a-mut:#b0b4ba;--a-bd:#363a3f;--a-in:#2a2b2f;--a-ac:#3b9eff;--a-err:#ff8dcc;--a-soft:#2e3035}',
    '.astra-md h2{margin:0 0 4px;font-size:18px;font-weight:600;color:var(--a-fg)}',
    '.astra-md p{margin:0 0 12px;color:var(--a-mut)}',
    '.astra-md label.astra-l{display:block;font-weight:500;margin:12px 0 4px;color:var(--a-fg)}',
    '.astra-md input[type=text],.astra-md input[type=tel],.astra-md input[type=password]{width:100%;box-sizing:border-box;padding:9px 12px;border-radius:8px;border:1px solid var(--a-bd);background:var(--a-in);color:var(--a-fg);font-size:14px;outline:none}',
    '.astra-md input[type=text]:focus,.astra-md input[type=tel]:focus,.astra-md input[type=password]:focus{border-color:var(--a-ac)}',
    '.astra-md .astra-h{font-size:12px;color:var(--a-mut);margin-top:4px}',
    '.astra-md .astra-ck{display:flex;gap:8px;align-items:center;margin-top:14px;cursor:pointer;color:var(--a-fg)}',
    '.astra-md .astra-opt{display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border:1px solid var(--a-bd);border-radius:10px;margin-top:8px;cursor:pointer;color:var(--a-fg)}',
    '.astra-md .astra-opt small{display:block;color:var(--a-mut)}',
    '.astra-md .astra-opt.astra-on{border-color:var(--a-ac);background:var(--a-soft)}',
    '.astra-md .astra-row{display:flex;gap:8px;justify-content:flex-end;margin-top:20px}',
    '.astra-md button.astra-b{border:1px solid var(--a-bd);background:var(--a-in);color:var(--a-fg);border-radius:8px;padding:8px 16px;font-size:14px;cursor:pointer}',
    '.astra-md button.astra-b.astra-pri{background:var(--a-ac);border-color:var(--a-ac);color:#fff}',
    '.astra-md button.astra-b.astra-danger{background:#e5484d;border-color:#e5484d;color:#fff}',
    '.astra-md button.astra-b:disabled{opacity:.6;cursor:not-allowed}',
    '.astra-md .astra-err{color:var(--a-err);background:var(--a-soft);border-radius:8px;padding:10px 12px;margin-top:12px}',
    '.astra-md .astra-qr{display:flex;justify-content:center;margin:12px 0}',
    '.astra-md .astra-qr svg{border-radius:10px;border:1px solid var(--a-bd);max-width:100%;height:auto}',
    '.astra-md .astra-code{font:600 28px/1.2 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:6px;text-align:center;padding:14px;border-radius:10px;background:var(--a-soft);color:var(--a-fg);margin:12px 0;user-select:all}',
    '.astra-md ol{margin:8px 0 0;padding-left:20px;color:var(--a-mut)}',
    '.astra-md .astra-wait{display:flex;align-items:center;gap:8px;color:var(--a-mut);margin-top:12px}',
    '.astra-md .astra-sp{width:14px;height:14px;border-radius:50%;border:2px solid var(--a-bd);border-top-color:var(--a-ac);animation:astra-spin .8s linear infinite}',
    '.astra-md .astra-ok{font-size:44px;text-align:center;margin:4px 0}',
    '.astra-md select{width:auto!important;min-width:0!important;display:inline-block!important;flex:0 0 auto;height:auto!important;margin:0!important;padding:4px 8px;border-radius:6px;border:1px solid var(--a-bd);background:var(--a-in);color:var(--a-fg);font-size:13px}',
    '.astra-md .astra-ind{margin-left:24px;margin-top:2px}',
    '.astra-md .astra-sub{font-size:14px;font-weight:500;margin-top:14px}',
    '.astra-md .astra-modes{margin-left:4px}',
    '.astra-md.astra-inline{max-width:none;width:auto;max-height:none;overflow:visible;box-shadow:none;margin:32px 0 8px}',
    '.astra-md h3{margin:22px 0 4px;font-size:15px;font-weight:600;color:var(--a-fg)}',
    '.astra-md .astra-pill{display:inline-block;font-size:12px;font-weight:500;padding:2px 10px;border-radius:999px;margin-left:10px;vertical-align:middle;background:var(--a-soft)}',
    '.astra-md .astra-on-t{color:#30a46c}.astra-md .astra-off-t{color:var(--a-err)}',
    '.astra-md .astra-saved{font-size:12px;color:var(--a-mut);margin-top:8px;min-height:16px}',
    '.astra-md .astra-inrow{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:10px}',
    '.astra-md .astra-inrow input[type=text]{flex:1;min-width:180px;width:auto}',
    '.astra-md table.astra-keys{width:100%;border-collapse:collapse;margin-top:10px;font-size:13px}',
    '.astra-md table.astra-keys th,.astra-md table.astra-keys td{padding:7px 8px;border-top:1px solid var(--a-bd);text-align:left;color:var(--a-fg)}',
    '.astra-md table.astra-keys th{color:var(--a-mut);font-weight:500}',
    '.astra-md .astra-secret{font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;word-break:break-all;background:var(--a-soft);color:var(--a-fg);padding:10px 12px;border-radius:8px;margin-top:8px;user-select:all}',
    '.astra-md .astra-alert{display:flex;gap:8px;align-items:flex-start;margin-top:8px;padding:10px 12px;border-radius:10px;border:1px solid #f59e0b;background:rgba(245,158,11,.12);color:var(--a-fg);font-size:13px;line-height:1.4}',
    '.astra-md .astra-alert-i{color:#d97706;font-size:16px;line-height:1.1}',
    '.astra-md .astra-warn{border:1px solid var(--a-ac);border-radius:10px;padding:12px;margin-top:12px}',
    '.astra-md ul.astra-list{margin:6px 0 0;padding-left:20px;color:var(--a-mut);list-style:disc}',
    '.astra-md ul.astra-list li{margin:2px 0}',
    '.astra-md code{font:12px ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--a-soft);padding:1px 5px;border-radius:4px}',
    '.astra-md .astra-imp{margin-top:12px;padding:12px;border-radius:10px;border:1px solid var(--a-bd);color:var(--a-fg);font-size:13px;line-height:1.4}',
    '.astra-md .astra-imp-head{display:flex;align-items:center;gap:10px}',
    '.astra-md .astra-imp-head>span:nth-child(3){margin-left:auto;color:var(--a-mut);white-space:nowrap}',
    '.astra-md .astra-imp .astra-sp{flex:0 0 auto}',
    '.astra-md .astra-lb h3{position:relative}',
    '.astra-md .astra-tip-w>button{margin-left:6px;padding:0 4px;border:0;border-radius:6px;background:none;color:var(--a-mut);font:inherit;font-weight:400;line-height:inherit;cursor:pointer}',
    // el borde separa el globo de la tarjeta (en oscuro los dos fondos son casi iguales)
    '.astra-md .astra-tip{display:none;position:absolute;z-index:2;left:0;right:0;top:100%;padding:12px 14px;border:1px solid #8b8d98;border-radius:10px;background:#1c1e21;color:#fff;font-size:12px;font-weight:400;line-height:1.6;box-shadow:0 8px 24px rgba(0,0,0,.35)}',
    '.astra-md .astra-tip-w>button[aria-expanded=true]+.astra-tip{display:block}',
    '.astra-md .astra-bar{height:8px;border-radius:999px;background:var(--a-soft);overflow:hidden;margin-top:8px}',
    '.astra-md .astra-bar>div{height:100%;background:var(--a-ac)}',
    '@keyframes astra-spin{to{transform:rotate(360deg)}}'
  ].join('');

  var ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M3 21l1.6-4.6A8.5 8.5 0 1 1 8 19.6L3 21z"/><path d="M9.2 8.6c.3 1.9 2.2 4.1 4.3 4.9l1.3-1.2 2 .9c-.2 1-1 1.7-2 1.7-3.3 0-6.5-3.2-6.5-6.4 0-.9.6-1.6 1.6-1.9l.9 2"/></svg>';

  // ---------------- utilidades ----------------
  function el(tag, attrs, children) {
    var n = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'text') n.textContent = attrs[k];
      else if (k === 'class') n.className = attrs[k];
      else if (k.indexOf('on') === 0) n.addEventListener(k.slice(2), attrs[k]);
      else n.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) { if (c) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }

  /** Lee los headers devise de la cookie de sesión de Chatwoot. Nunca se guardan ni se muestran. */
  function readDevise() {
    try {
      var m = document.cookie.match(/(?:^|;\s*)cw_d_session_info=([^;]*)/);
      if (!m) return null;
      var o = JSON.parse(decodeURIComponent(m[1]));
      if (!o || !o['access-token'] || !o.client || !o.uid) return null;
      return { 'access-token': o['access-token'], client: o.client, uid: o.uid };
    } catch (e) { return null; }
  }

  function isDark() {
    var h = document.documentElement, b = document.body;
    if ((h && (h.classList.contains('dark') || h.getAttribute('data-theme') === 'dark')) || (b && b.classList.contains('dark'))) return true;
    if ((h && h.classList.contains('light')) || (b && b.classList.contains('light'))) return false;
    try { return window.matchMedia('(prefers-color-scheme: dark)').matches; } catch (e) { return false; }
  }

  function api(method, path, body) {
    var d = readDevise();
    if (!d) return Promise.reject(Object.assign(new Error('Tu sesión de Chatwoot no se encontró. Recarga la página e inicia sesión de nuevo.'), { status: 401 }));
    var headers = { 'access-token': d['access-token'], client: d.client, uid: d.uid };
    if (body) headers['Content-Type'] = 'application/json';
    return fetch(PROV + path, { method: method, headers: headers, body: body ? JSON.stringify(body) : undefined, credentials: 'omit' })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (!r.ok) throw Object.assign(new Error(j.error || 'Ocurrió un error inesperado.'), { status: r.status, code: j.code, data: j });
          return j;
        });
      }, function () { throw Object.assign(new Error('No se pudo conectar con el servicio de conexión. Revisa tu internet e inténtalo de nuevo.'), { status: 0 }); });
  }

  // ---------------- modal ----------------
  var modal = null;

  function closeModal() {
    if (!modal) return;
    modal.stopped = true;
    if (modal.timer) clearTimeout(modal.timer);
    document.removeEventListener('keydown', modal.onKey, true);
    if (modal.root && modal.root.parentNode) modal.root.parentNode.removeChild(modal.root);
    modal = null;
  }

  /** prev: valores iniciales del formulario (p. ej. { existingInboxId, lockExisting } desde los ajustes de una bandeja). */
  function openModal(accountId, prev) {
    if (modal) return;
    var ov = el('div', { class: 'astra-ov', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Conectar WhatsApp + Llamadas' });
    var box = el('div', { class: 'astra-md' + (isDark() ? ' astra-dark' : '') });
    ov.appendChild(box);
    document.body.appendChild(ov);
    modal = { root: ov, box: box, accountId: accountId, stopped: false, provisionId: null, timer: null };
    modal.onKey = function (e) { if (e.key === 'Escape' && modal && modal.canEsc) { e.stopPropagation(); closeModal(); } };
    document.addEventListener('keydown', modal.onKey, true);
    renderForm(prev || {});
  }

  function setBox(nodes, canEsc) {
    modal.canEsc = !!canEsc;
    modal.box.textContent = '';
    nodes.forEach(function (n) { modal.box.appendChild(n); });
  }

  function renderForm(prev) {
    var method = prev.method || 'qr';
    var name = el('input', { type: 'text', maxlength: '60', value: prev.name || 'WhatsApp', id: 'astra-name', autocomplete: 'off' });
    var phone = el('input', { type: 'tel', value: prev.phone || '', id: 'astra-phone', placeholder: 'Ej. 5215512345678', autocomplete: 'off', inputmode: 'tel' });
    var rec = el('input', { type: 'checkbox', id: 'astra-rec' });
    rec.checked = prev.record !== false;
    var mirror = el('input', { type: 'checkbox', id: 'astra-mirror' });
    mirror.checked = prev.mirrorApi === true;
    var groups = el('input', { type: 'checkbox', id: 'astra-groups' });
    groups.checked = prev.groups !== false;
    var hist = el('input', { type: 'checkbox', id: 'astra-hist' });
    hist.checked = prev.importHistory === true;
    // anuncios de Meta: atributos de la cuenta (se crean al conectar). Si ya existen, activado y bloqueado.
    var ads = el('input', { type: 'checkbox', id: 'astra-ads' });
    ads.checked = prev.metaAds === true;
    var accAds = modal.accountId;
    var adsNote = el('div', { class: 'astra-h astra-ind' });
    function setAdsNote(prefix) {
      var link = el('a', { href: '/app/accounts/' + accAds + '/settings/integrations', text: 'Integraciones → ' + META_TITLE });
      link.addEventListener('click', function () { closeModal(); });
      adsNote.textContent = '';
      [prefix + 'La API de conversiones (CAPI) se configura en ', link, '.'].forEach(function (n) {
        adsNote.appendChild(typeof n === 'string' ? document.createTextNode(n) : n);
      });
    }
    setAdsNote('Activa esta opción si este número se utiliza para recibir anuncios desde Meta Ads. ');
    api('GET', '/account/capi?accountId=' + accAds).then(function (d) {
      if (!modal || modal.accountId !== accAds || !d || !d.ads) return;
      ads.checked = true; ads.disabled = true;
      setAdsNote('Ya activado en esta cuenta. ');
    }, function () { /* sin permiso o sin red: la casilla sigue disponible */ });
    var histDays = daysSelect('astra-hist-days', prev.importHistoryDays || 30);
    histDays.disabled = !hist.checked;
    var err = el('div', { class: 'astra-err', style: 'display:none' });

    // bandeja: nueva o una existente de tipo API (conserva historial, agentes y automatizaciones)
    var useExisting = prev.existingInboxId ? true : false;
    var optNew = el('label', { class: 'astra-opt' }), optOld = el('label', { class: 'astra-opt' });
    var rNew = el('input', { type: 'radio', name: 'astra-target', value: 'new' }), rOld = el('input', { type: 'radio', name: 'astra-target', value: 'existing', id: 'astra-target-existing' });
    optNew.appendChild(rNew); optNew.appendChild(el('span', null, ['Crear una bandeja nueva', el('small', { text: 'Se crea una bandeja para este número.' })]));
    optOld.appendChild(rOld); optOld.appendChild(el('span', null, ['Usar una bandeja existente', el('small', { text: 'Conserva su historial, agentes y automatizaciones.' })]));
    var existing = el('select', { id: 'astra-existing', disabled: 'disabled', style: 'width:100%!important;display:block!important;margin-top:4px!important;padding:8px 10px' }, [el('option', { value: '', text: 'Cargando bandejas…' })]);
    var otherHint = el('div', { class: 'astra-h', text: 'Antes de conectar, apaga el número en el servicio anterior. Si no, los mensajes entrarán dos veces.' });
    var otherWarn = el('div', { class: 'astra-alert', role: 'alert', style: 'display:none' }, [
      el('span', { class: 'astra-alert-i', 'aria-hidden': 'true', text: '⚠' }),
      el('span', { text: 'Este número ya está conectado en otro proveedor. Si continúas, dejará de funcionar allí. Una vez completado este paso, no se podrá deshacer.' })
    ]);
    var existingBox = el('div', null, [
      el('label', { class: 'astra-l', for: 'astra-existing', text: 'Bandeja existente (tipo API)' }), existing,
      otherWarn, otherHint
    ]);
    function syncExisting() {
      var opt = existing.options[existing.selectedIndex];
      var other = !!(opt && opt.getAttribute('data-other') === '1');
      otherWarn.style.display = other ? '' : 'none';
      otherHint.style.display = other ? 'none' : '';
    }
    existing.addEventListener('change', syncExisting);
    var nameBox = el('div', null, [el('label', { class: 'astra-l', for: 'astra-name', text: 'Nombre de la bandeja' }), name]);
    var histOff = el('div', { class: 'astra-h', style: 'margin-top:14px', text: 'Importar conversaciones: no es necesario, el historial de esta bandeja ya está en el CRM.' });
    var histBox = el('div', null, [
      el('label', { class: 'astra-ck' }, [hist, 'Importar conversaciones anteriores de los últimos', histDays]),
      el('div', { class: 'astra-h astra-ind', text: 'Llegan con su fecha original, sin reenviar nada a tus contactos. Las conversaciones importadas quedan resueltas y se reabren cuando el contacto vuelve a escribir.' })
    ]);
    function syncTarget() {
      useExisting = rOld.checked;
      optNew.className = 'astra-opt' + (useExisting ? '' : ' astra-on');
      optOld.className = 'astra-opt' + (useExisting ? ' astra-on' : '');
      existingBox.style.display = useExisting ? '' : 'none';
      nameBox.style.display = useExisting ? 'none' : '';
      histOff.style.display = useExisting ? '' : 'none';
      histBox.style.display = useExisting ? 'none' : '';
      if (useExisting) hist.checked = false;
      hist.disabled = useExisting;
      histDays.disabled = useExisting || !hist.checked;
    }
    rNew.checked = !useExisting; rOld.checked = useExisting;
    rNew.addEventListener('change', syncTarget); rOld.addEventListener('change', syncTarget);
    hist.addEventListener('change', function () { histDays.disabled = !hist.checked; });
    syncTarget();
    // abierto desde los ajustes de una bandeja: la bandeja ya está elegida y no se cambia
    var locked = !!(prev.lockExisting && prev.existingInboxId);
    if (locked) { optNew.style.display = 'none'; optOld.style.display = 'none'; }
    var owner = modal;
    var gone = function () { return modal !== owner || owner.stopped || !existing.isConnected; };
    api('GET', '/inbox/available?accountId=' + encodeURIComponent(modal.accountId)).then(function (r) {
      if (gone()) return;
      var list = (r && r.inboxes) || [];
      existing.textContent = '';
      if (!list.length) {
        existing.appendChild(el('option', { value: '', text: 'No hay bandejas de tipo API disponibles' }));
        existing.parentNode.appendChild(el('div', { class: 'astra-h', text: 'Si tu número se desconectó, no crees una bandeja nueva: entra a su bandeja → Configuración → Reconectar.' }));
        return;
      }
      existing.appendChild(el('option', { value: '', text: 'Elige una bandeja…' }));
      list.forEach(function (ib) {
        var o = el('option', { value: String(ib.id), text: ib.name + ' (#' + ib.id + ')' });
        if (ib.otherProvider) o.setAttribute('data-other', '1');
        existing.appendChild(o);
      });
      if (prev.existingInboxId) existing.value = String(prev.existingInboxId);
      existing.disabled = locked;
      if (locked && existing.value !== String(prev.existingInboxId)) {
        err.textContent = 'Esta bandeja ya no se puede conectar (quizá ya está conectada). Recarga la página.';
        err.style.display = '';
      }
      syncExisting();
    }, function () {
      if (gone()) return;
      existing.textContent = '';
      existing.appendChild(el('option', { value: '', text: 'No se pudieron cargar las bandejas' }));
    });
    // número: nuevo, o recuperar uno desvinculado (se borró su bandeja; CallFull lo guarda el plazo que tenga configurado)
    var recovering = false;
    var optFresh = el('label', { class: 'astra-opt' }), optRecover = el('label', { class: 'astra-opt' });
    var rFresh = el('input', { type: 'radio', name: 'astra-num', value: 'new' }), rRecover = el('input', { type: 'radio', name: 'astra-num', value: 'recover' });
    optFresh.appendChild(rFresh); optFresh.appendChild(el('span', null, ['Un número nuevo', el('small', { text: 'Vincula un número que no estaba conectado.' })]));
    optRecover.appendChild(rRecover); optRecover.appendChild(el('span', null, ['Recuperar un número desvinculado', el('small', { text: 'Su bandeja se borró hace poco. Conserva su historial y configuración.' })]));
    var recSel = el('select', { id: 'astra-recover', style: 'width:100%!important;display:block!important;margin-top:4px!important;padding:8px 10px' });
    var recHint = el('div', { class: 'astra-h' });
    var recSelBox = el('div', null, [el('label', { class: 'astra-l', for: 'astra-recover', text: 'Número a recuperar' }), recSel, recHint]);
    var recBox = el('div', { style: 'display:none' }, [
      el('div', { class: 'astra-l', text: '¿Qué número?', style: 'font-weight:500' }), optFresh, optRecover, recSelBox
    ]);
    var recList = [];
    var autoFill = { name: '', phone: '' };
    function dateText(ms) {
      var d = new Date(Number(ms));
      if (!isFinite(d.getTime())) return '';
      function p2(x) { return (x < 10 ? '0' : '') + x; }
      return p2(d.getDate()) + '/' + p2(d.getMonth() + 1) + '/' + d.getFullYear();
    }
    function untilText(n) {
      var t = dateText(n.purgeAt);
      return t ? 'Se puede recuperar hasta el ' + t : '';
    }
    function syncRecover() {
      recovering = rRecover.checked;
      optFresh.className = 'astra-opt' + (recovering ? '' : ' astra-on');
      optRecover.className = 'astra-opt' + (recovering ? ' astra-on' : '');
      recSelBox.style.display = recovering ? '' : 'none';
      var n = null;
      for (var i = 0; i < recList.length; i++) if (recList[i].sessionId === recSel.value) n = recList[i];
      if (recovering && n) {
        // se rellena si el campo está vacío, con el valor por defecto o con lo que rellenamos antes
        var nv = name.value.trim(), pv = phone.value.trim();
        if (n.phone && (!pv || pv === autoFill.phone)) { phone.value = n.phone; autoFill.phone = n.phone; }
        if (n.name && (!nv || nv === 'WhatsApp' || nv === autoFill.name)) { name.value = n.name; autoFill.name = n.name; }
        recHint.textContent = 'Vincúlalo con el mismo número' + (n.phone ? ' (+' + n.phone + ')' : '') +
          '. ' + (untilText(n) ? untilText(n) + '; después se borra y ya no se puede recuperar.' : 'Si no lo recuperas a tiempo, se borra y ya no se puede recuperar.');
      }
    }
    rFresh.checked = true;
    rFresh.addEventListener('change', syncRecover); rRecover.addEventListener('change', syncRecover);
    recSel.addEventListener('change', syncRecover);
    api('GET', '/inbox/recoverable?accountId=' + encodeURIComponent(modal.accountId)).then(function (r) {
      if (gone()) return;
      recList = (r && r.numbers) || [];
      if (!recList.length || locked) return;
      recSel.textContent = '';
      recList.forEach(function (n) {
        recSel.appendChild(el('option', { value: n.sessionId, text: (n.name || 'Número') + (n.phone ? ' · +' + n.phone : '') + (untilText(n) ? ' · ' + untilText(n) : '') }));
      });
      if (prev.recoverSessionId) { recSel.value = prev.recoverSessionId; rRecover.checked = true; }
      recBox.style.display = '';
      syncRecover();
    }, function () { /* sin lista: se conecta un número nuevo */ });

    var optQr = el('label', { class: 'astra-opt' }), optCode = el('label', { class: 'astra-opt' });
    var rQr = el('input', { type: 'radio', name: 'astra-m', value: 'qr' }), rCode = el('input', { type: 'radio', name: 'astra-m', value: 'code' });
    optQr.appendChild(rQr); optQr.appendChild(el('span', null, ['Escanear QR', el('small', { text: 'Escanea un código con la cámara de WhatsApp.' })]));
    optCode.appendChild(rCode); optCode.appendChild(el('span', null, ['Código de 8 caracteres', el('small', { text: 'Escribe un código en WhatsApp (requiere tu número).' })]));
    function sync() {
      method = rCode.checked ? 'code' : 'qr';
      optQr.className = 'astra-opt' + (method === 'qr' ? ' astra-on' : '');
      optCode.className = 'astra-opt' + (method === 'code' ? ' astra-on' : '');
    }
    rQr.checked = method === 'qr'; rCode.checked = method === 'code';
    rQr.addEventListener('change', sync); rCode.addEventListener('change', sync); sync();

    var go = el('button', { class: 'astra-b astra-pri', type: 'button', text: 'Conectar' });
    var cancel = el('button', { class: 'astra-b', type: 'button', text: 'Cancelar', onclick: closeModal });
    go.addEventListener('click', function () {
      var n = name.value.trim(), p = phone.value.trim();
      var digits = p.replace(/\D/g, '');
      var msg = '';
      var exId = useExisting ? Number(existing.value) : 0;
      var recId = recovering ? recSel.value : '';
      if (recovering && !recId) msg = 'Elige el número que quieres recuperar.';
      else if (useExisting && !exId) msg = 'Elige la bandeja existente que quieres conectar.';
      else if (!useExisting && !n) msg = 'Escribe un nombre para la bandeja.';
      else if (!digits) msg = 'Escribe tu número de WhatsApp con código de país (ej. 5215512345678).';
      else if (p && (digits.length < 8 || digits.length > 15 || !/^\+?[\d\s\-()]+$/.test(p))) msg = 'El número no es válido: usa solo dígitos con código de país (ej. 5215512345678).';
      else if (method === 'code' && !digits) msg = 'Para el código de 8 caracteres necesitas escribir tu número con código de país.';
      if (msg) { err.textContent = msg; err.style.display = ''; return; }
      start({
        name: n, phone: digits, record: rec.checked, method: method,
        mirrorApi: mirror.checked, groups: groups.checked, importHistory: !useExisting && hist.checked, importHistoryDays: Number(histDays.value),
        metaAds: ads.checked && !ads.disabled,
        existingInboxId: exId || null,
        recoverSessionId: recId || null,
        lockExisting: locked
      });
    });

    setBox([
      el('h2', { text: 'WhatsApp + Llamadas' }),
      el('p', { text: locked
        ? 'Conecta el número de WhatsApp de esta bandeja. Conserva su historial, agentes y automatizaciones.'
        : 'Conecta tu número de WhatsApp para chatear y recibir/hacer llamadas desde este CRM.' }),
      recBox,
      optNew, optOld, existingBox, nameBox,
      el('label', { class: 'astra-l', for: 'astra-phone', text: 'Número de WhatsApp (con código de país)' }), phone,
      el('div', { class: 'astra-h', text: 'Solo dígitos, sin espacios. Ej.: 5215512345678' }),
      el('label', { class: 'astra-ck' }, [rec, 'Grabar llamadas']),
      el('label', { class: 'astra-ck' }, [mirror, 'Mostrar en el CRM los mensajes enviados por API (ej. n8n)']),
      el('div', { class: 'astra-h astra-ind', text: MIRROR_HINT }),
      el('label', { class: 'astra-ck' }, [groups, GROUPS_LABEL]),
      el('div', { class: 'astra-h astra-ind', text: GROUPS_HINT }),
      el('label', { class: 'astra-ck' }, [ads, ADS_LABEL]),
      adsNote,
      histBox,
      histOff,
      el('div', { class: 'astra-l', text: 'Método de emparejamiento', style: 'margin-top:14px;font-weight:500' }), optQr, optCode,
      err,
      el('div', { class: 'astra-row' }, [cancel, go])
    ], true);
    name.focus();
  }

  /** Ventana fija (un clic fuera no la cierra) para la tarjeta de una bandeja. */
  function openFixed(accountId, label) {
    var ov = el('div', { class: 'astra-ov', role: 'dialog', 'aria-modal': 'true', 'aria-label': label });
    var box = el('div', { class: 'astra-md' + (isDark() ? ' astra-dark' : '') });
    ov.appendChild(box);
    document.body.appendChild(ov);
    modal = { root: ov, box: box, accountId: accountId, stopped: false, provisionId: null, timer: null };
    modal.onKey = function (e) { if (e.key === 'Escape' && modal && modal.canEsc) { e.stopPropagation(); closeModal(); } };
    document.addEventListener('keydown', modal.onKey, true);
  }

  /** Reconectar el número de una bandeja que ya existe: solo pide el método (QR o código). */
  function openReconnect(accountId, inboxId) {
    if (modal) return;
    openFixed(accountId, 'Reconectar WhatsApp');
    renderReconnect({ reconnect: true, inboxId: inboxId });
  }

  /** Confirmar antes de desvincular el número de una bandeja. */
  function openDisconnect(accountId, inboxId) {
    if (modal) return;
    openFixed(accountId, 'Desconectar WhatsApp');
    var owner = modal;
    var err = el('div', { class: 'astra-err', style: 'display:none' });
    var yes = el('button', { class: 'astra-b astra-danger', type: 'button', text: 'Desconectar' });
    var no = el('button', { class: 'astra-b', type: 'button', text: 'Cancelar', onclick: closeModal });
    yes.addEventListener('click', function () {
      yes.disabled = true; no.disabled = true; owner.canEsc = false; err.style.display = 'none';
      api('POST', '/inbox/disconnect', { accountId: accountId, inboxId: inboxId }).then(function () {
        if (modal === owner) closeModal();
        reloadInboxCard();
      }, function (e) {
        if (modal !== owner) return;
        yes.disabled = false; no.disabled = false; owner.canEsc = true;
        err.textContent = e.message; err.style.display = '';
      });
    });
    setBox([
      el('h2', { text: '¿Desconectar este número?' }),
      el('p', { text: 'El CRM dejará de enviar y recibir mensajes y llamadas de este número. Tu WhatsApp en el celular sigue igual.' }),
      el('p', { text: 'Se conservan la bandeja, las conversaciones y estas opciones. Para volver a conectarlo tendrás que escanear el código QR.' }),
      err,
      el('div', { class: 'astra-row' }, [no, yes])
    ], true);
  }

  function renderReconnect(prev) {
    var method = prev.method || 'qr';
    var phone = el('input', { type: 'tel', value: prev.phone || '', id: 'astra-phone', placeholder: 'Ej. 5215512345678', autocomplete: 'off', inputmode: 'tel' });
    var phoneBox = el('div', null, [
      el('label', { class: 'astra-l', for: 'astra-phone', text: 'Tu número de WhatsApp (con código de país)' }), phone,
      el('div', { class: 'astra-h', text: 'Solo dígitos, sin espacios. Ej.: 5215512345678' })
    ]);
    var err = el('div', { class: 'astra-err', style: 'display:none' });
    var optQr = el('label', { class: 'astra-opt' }), optCode = el('label', { class: 'astra-opt' });
    var rQr = el('input', { type: 'radio', name: 'astra-m', value: 'qr' }), rCode = el('input', { type: 'radio', name: 'astra-m', value: 'code' });
    optQr.appendChild(rQr); optQr.appendChild(el('span', null, ['Escanear QR', el('small', { text: 'Escanea un código con la cámara de WhatsApp.' })]));
    optCode.appendChild(rCode); optCode.appendChild(el('span', null, ['Código de 8 caracteres', el('small', { text: 'Escribe un código en WhatsApp (requiere tu número).' })]));
    function sync() {
      method = rCode.checked ? 'code' : 'qr';
      optQr.className = 'astra-opt' + (method === 'qr' ? ' astra-on' : '');
      optCode.className = 'astra-opt' + (method === 'code' ? ' astra-on' : '');
      phoneBox.style.display = method === 'code' ? '' : 'none';
    }
    rQr.checked = method === 'qr'; rCode.checked = method === 'code';
    rQr.addEventListener('change', sync); rCode.addEventListener('change', sync); sync();

    var go = el('button', { class: 'astra-b astra-pri', type: 'button', text: 'Reconectar' });
    var cancel = el('button', { class: 'astra-b', type: 'button', text: 'Cancelar', onclick: closeModal });
    go.addEventListener('click', function () {
      var p = phone.value.trim(), digits = p.replace(/\D/g, '');
      var msg = '';
      if (method === 'code' && !digits) msg = 'Para el código de 8 caracteres necesitas escribir tu número con código de país.';
      else if (method === 'code' && (digits.length < 8 || digits.length > 15)) msg = 'El número no es válido: usa solo dígitos con código de país (ej. 5215512345678).';
      if (msg) { err.textContent = msg; err.style.display = ''; return; }
      var form = { reconnect: true, inboxId: prev.inboxId, method: method, phone: method === 'code' ? digits : '' };
      renderLoading('Preparando la conexión…');
      api('POST', '/inbox/reconnect', { accountId: modal.accountId, inboxId: form.inboxId, method: form.method, phone: form.phone || undefined })
        .then(function (r) {
          // ya estaba conectado: no se toca, solo se actualiza la tarjeta
          if (r.connected) { closeModal(); reloadInboxCard(); return; }
          if (!modal || modal.stopped) { api('DELETE', '/provision/' + encodeURIComponent(r.provisionId)).catch(function () {}); return; }
          modal.provisionId = r.provisionId;
          modal.form = form;
          modal.failures = 0;
          poll();
        })
        .catch(function (e) { if (modal && !modal.stopped) renderError(e.message, form); });
    });

    setBox([
      el('h2', { text: 'Reconectar WhatsApp' }),
      el('p', { text: 'Vuelve a vincular tu número. Conserva su historial, agentes y automatizaciones: no se crea una bandeja nueva.' }),
      el('div', { class: 'astra-l', text: 'Método de emparejamiento', style: 'margin-top:14px;font-weight:500' }), optQr, optCode,
      phoneBox, err,
      el('div', { class: 'astra-row' }, [cancel, go])
    ], true);
  }

  function renderError(message, form) {
    var retry = el('button', { class: 'astra-b astra-pri', type: 'button', text: 'Reintentar', onclick: function () { if (form && form.reconnect) renderReconnect(form); else renderForm(form || {}); } });
    setBox([
      el('h2', { text: 'No se pudo completar' }),
      el('div', { class: 'astra-err', text: message }),
      el('div', { class: 'astra-row' }, [el('button', { class: 'astra-b', type: 'button', text: 'Cerrar', onclick: closeModal }), retry])
    ], true);
  }

  function renderLoading(text) {
    setBox([
      el('h2', { text: 'WhatsApp + Llamadas' }),
      el('div', { class: 'astra-wait' }, [el('span', { class: 'astra-sp' }), text])
    ], false);
  }

  function start(form) {
    renderLoading('Creando la conexión…');
    api('POST', '/provision', {
      accountId: modal.accountId, inboxName: form.name, phone: form.phone, record: form.record, method: form.method,
      mirrorApi: !!form.mirrorApi, groups: form.groups !== false, metaAds: form.metaAds === true, importHistory: !!form.importHistory, importHistoryDays: form.importHistoryDays || 30,
      existingInboxId: form.existingInboxId || undefined,
      recoverSessionId: form.recoverSessionId || undefined,
      asNew: form.asNew === true ? true : undefined
    })
      .then(function (r) {
        if (!modal || modal.stopped) {
          // el usuario cerró mientras se creaba: revertir
          api('DELETE', '/provision/' + encodeURIComponent(r.provisionId)).catch(function () {});
          return;
        }
        modal.provisionId = r.provisionId;
        modal.form = form;
        modal.failures = 0;
        poll();
      })
      .catch(function (e) {
        if (!modal || modal.stopped) return;
        if (e && e.code === 'number_exists' && e.data && e.data.sessionId) return renderNumberExists(e.data, form);
        if (e && e.code === 'number_in_inbox' && e.data && e.data.inboxId) return renderNumberInInbox(e, form);
        renderError(e.message, form);
      });
  }

  /** El número ya existe en CallFull sin bandeja: recuperarlo (con su historial) o conectarlo como nuevo. */
  function renderNumberExists(data, form) {
    var again = function (patch) {
      var f = {};
      Object.keys(form).forEach(function (k) { f[k] = form[k]; });
      Object.keys(patch).forEach(function (k) { f[k] = patch[k]; });
      start(f);
    };
    setBox([
      el('h2', { text: 'Este número ya estuvo conectado' }),
      el('p', { text: 'Este número ya estuvo conectado y todavía se puede recuperar, con su historial. ¿Quieres recuperarlo?' }),
      el('div', { class: 'astra-row' }, [
        el('button', { class: 'astra-b', type: 'button', text: 'Cancelar', onclick: closeModal }),
        el('button', { class: 'astra-b', type: 'button', text: 'Conectar como nuevo', onclick: function () { again({ asNew: true, recoverSessionId: null }); } }),
        el('button', { class: 'astra-b astra-pri', type: 'button', text: 'Recuperar', onclick: function () { again({ recoverSessionId: data.sessionId, asNew: false }); } })
      ])
    ], true);
  }

  /** El número ya está conectado en otra bandeja de esta cuenta: se dice cuál y se ofrece ir a ella. */
  function renderNumberInInbox(e, form) {
    var target = '/app/accounts/' + modal.accountId + '/settings/inboxes/' + encodeURIComponent(e.data.inboxId);
    setBox([
      el('h2', { text: 'Este número ya está conectado' }),
      el('div', { class: 'astra-err', text: e.message }),
      el('div', { class: 'astra-row' }, [
        el('button', { class: 'astra-b', type: 'button', text: 'Cerrar', onclick: closeModal }),
        el('button', { class: 'astra-b astra-pri', type: 'button', text: 'Ir a esa bandeja', onclick: function () { window.location.assign(target); } })
      ])
    ], true);
  }

  var lastShown = '';
  function renderPairing(st) {
    var key = st.state + '|' + (st.qr || st.code || '');
    if (key === lastShown) return;
    lastShown = key;
    var nodes = [el('h2', { text: 'Vincula tu WhatsApp' })];
    if (st.state === 'qr') {
      var holder = el('div', { class: 'astra-qr' });
      try { holder.innerHTML = qrToSvg(st.qr, 240); } catch (e) { holder.textContent = 'No se pudo mostrar el QR. Cancela e inténtalo con el código de 8 caracteres.'; }
      nodes.push(el('p', { text: 'Escanea este código QR con tu teléfono:' }), holder,
        el('ol', null, [el('li', { text: 'Abre WhatsApp en tu teléfono.' }), el('li', { text: 'Ve a Dispositivos vinculados → Vincular un dispositivo.' }), el('li', { text: 'Apunta la cámara a este código.' })]));
    } else if (st.state === 'code') {
      nodes.push(el('p', { text: 'Escribe este código en tu teléfono:' }), el('div', { class: 'astra-code', text: String(st.code || '').replace(/(.{4})(?=.)/, '$1-') }),
        el('ol', null, [el('li', { text: 'Abre WhatsApp en tu teléfono.' }), el('li', { text: 'Ve a WhatsApp → Dispositivos vinculados → Vincular con número de teléfono.' }), el('li', { text: 'Escribe el código de 8 caracteres.' })]));
    } else {
      nodes.push(el('div', { class: 'astra-wait' }, [el('span', { class: 'astra-sp' }), 'Preparando el emparejamiento…']));
    }
    if (st.state === 'qr' || st.state === 'code') nodes.push(el('div', { class: 'astra-wait' }, [el('span', { class: 'astra-sp' }), 'Esperando que vincules el dispositivo…']));
    nodes.push(el('div', { class: 'astra-row' }, [el('button', { class: 'astra-b', type: 'button', text: 'Cancelar', onclick: cancelProvision })]));
    setBox(nodes, false);
  }

  function cancelProvision() {
    var id = modal && modal.provisionId;
    lastShown = '';
    if (modal) { modal.stopped = true; if (modal.timer) clearTimeout(modal.timer); }
    if (id) api('DELETE', '/provision/' + encodeURIComponent(id)).catch(function () {});
    closeModal();
  }

  function poll() {
    if (!modal || modal.stopped) return;
    var cur = modal;
    api('GET', '/provision/' + encodeURIComponent(cur.provisionId) + '/status')
      .then(function (st) {
        if (modal !== cur || cur.stopped) return;
        cur.failures = 0;
        if (st.state === 'connected') return renderDone(st);
        if (st.state === 'mismatch') {
          return renderError('El número escaneado (+' + (st.scannedPhone || '') + ') ' +
            (st.expectedPhone ? 'no es el de esta bandeja (+' + st.expectedPhone + '). Si quieres usar otro número, elige "Código de 8 caracteres".' : 'no coincide con el que escribiste.'), cur.form);
        }
        if (st.state === 'expired' || st.state === 'cancelled') {
          return renderError(st.state === 'expired' ? 'El tiempo para vincular el dispositivo expiró. Inténtalo de nuevo.' : 'La conexión fue cancelada.', cur.form);
        }
        renderPairing(st);
        cur.timer = setTimeout(poll, POLL_MS);
      })
      .catch(function (e) {
        if (modal !== cur || cur.stopped) return;
        if (e.status === 401 || e.status === 403 || e.status === 404) return renderError(e.status === 404 ? 'La solicitud expiró o ya no existe. Inténtalo de nuevo.' : e.message, cur.form);
        cur.failures++;
        if (cur.failures >= 5) return renderError(e.message, cur.form);
        cur.timer = setTimeout(poll, POLL_MS * 2);
      });
  }

  function renderDone(st) {
    lastShown = '';
    if (modal.form && modal.form.reconnect) {
      // reconexión: se cierra y la tarjeta se vuelve a pedir y dibujar ("Conectado · +número")
      closeModal();
      reloadInboxCard();
      return;
    }
    var target = '/app/accounts/' + modal.accountId + '/settings/inboxes/' + encodeURIComponent(st.inboxId) +
      (modal.form && modal.form.lockExisting ? '/configuration' : ''); // desde los ajustes: vuelve a ver las opciones
    var timer = setTimeout(function () { window.location.assign(target); }, 2500);
    setBox([
      el('div', { class: 'astra-ok', text: '✅' }),
      el('h2', { text: '¡Listo!', style: 'text-align:center' }),
      st.warning ? el('div', { class: 'astra-warn', text: st.warning }) : null,
      el('p', { text: st.connectedPhone ? 'El número +' + st.connectedPhone + ' quedó conectado a tu CRM.' : 'Tu WhatsApp quedó conectado a tu CRM.', style: 'text-align:center' }),
      el('div', { class: 'astra-row', style: 'justify-content:center' }, [el('button', { class: 'astra-b astra-pri', type: 'button', text: 'Ir a la bandeja', onclick: function () { clearTimeout(timer); window.location.assign(target); } })])
    ], false);
  }

  // ---------------- inyección en la pantalla ----------------
  function ensureStyle() {
    if (document.getElementById('astra-connector-style')) return;
    var s = el('style', { id: 'astra-connector-style' });
    s.textContent = CSS;
    (document.head || document.documentElement).appendChild(s);
  }

  function findGrid() {
    var hs = document.querySelectorAll('h3');
    for (var i = 0; i < hs.length; i++) {
      var btn = hs[i].closest('button');
      var grid = btn && btn.parentElement;
      if (!grid) continue;
      var kids = 0;
      for (var j = 0; j < grid.children.length; j++) if (grid.children[j].tagName === 'BUTTON' && grid.children[j].querySelector('h3')) kids++;
      if (kids >= 3) return grid;
    }
    return null;
  }

  function buildCard(grid, accountId) {
    var tpl = null, i;
    for (i = 0; i < grid.children.length; i++) {
      var c = grid.children[i];
      if (c.tagName === 'BUTTON' && !c.disabled && c.querySelector('h3') && c.querySelector('p') && !c.hasAttribute(CARD_ATTR)) { tpl = c; break; }
    }
    if (!tpl) return null;
    var card = tpl.cloneNode(true);
    card.setAttribute(CARD_ATTR, '1');
    card.removeAttribute('disabled');
    card.setAttribute('type', 'button');
    card.removeAttribute('id');
    // quitar insignias/superposiciones (Beta, "Próximamente", etc.)
    Array.prototype.slice.call(card.querySelectorAll('.absolute')).forEach(function (n) { if (n.parentNode) n.parentNode.removeChild(n); });
    var h3 = card.querySelector('h3'), p = card.querySelector('p');
    Array.prototype.slice.call(h3.parentElement.children).forEach(function (n) { if (n !== h3) n.parentNode.removeChild(n); });
    h3.textContent = 'WhatsApp + Llamadas';
    h3.style.textTransform = 'none';
    p.textContent = 'Conecta tu número con un QR y recibe y haz llamadas desde el CRM.';
    // icono: primer contenedor circular (o el primer div) de la tarjeta
    var iconBox = card.querySelector('.rounded-full') || card.querySelector('div > div');
    if (iconBox) { iconBox.textContent = ''; iconBox.insertAdjacentHTML('beforeend', ICON_SVG); iconBox.style.color = 'inherit'; }
    card.addEventListener('click', function (ev) {
      ev.preventDefault(); ev.stopPropagation();
      var m = location.pathname.match(PATH_RE);
      if (m) openModal(Number(m[1]));
    });
    return card;
  }

  // ======================================================================
  //  Configuración de una bandeja ya conectada (Ajustes de la bandeja)
  // ======================================================================
  // las pestañas cambian la URL: .../inboxes/38, .../inboxes/38/configuration, etc.
  var INBOX_RE = /^\/app\/accounts\/(\d+)\/settings\/inboxes\/(\d+)(?:\/[a-z0-9_-]+)?\/?$/;
  var INBOX_ATTR = 'data-astra-inbox';
  var inboxState = { key: '', status: '', data: null };

  function daysSelect(id, value) {
    var s = el('select', { id: id, 'aria-label': 'Días de historial' });
    [7, 30, 90].forEach(function (d) {
      var o = el('option', { value: String(d), text: d + ' días' });
      if (Number(value) === d) o.selected = true;
      s.appendChild(o);
    });
    return s;
  }

  function copyText(text, btn) {
    var done = function () { var t = btn.textContent; btn.textContent = '¡Copiado!'; setTimeout(function () { btn.textContent = t; }, 1500); };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text).then(done, function () {}); return; }
    } catch (e) { /* fallback abajo */ }
    var ta = el('textarea', { style: 'position:fixed;opacity:0' });
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); done(); } catch (e) { /* noop */ }
    document.body.removeChild(ta);
  }

  function fmtDate(v) {
    if (!v) return '—';
    try { return new Date(v).toLocaleString(); } catch (e) { return String(v); }
  }

  /**
   * Pestaña "Configuración" de una bandeja API: Chatwoot muestra ahí la casilla
   * #hmacMandatory (id fijo, independiente del idioma). Devuelve el contenedor de
   * esa pestaña (hijo directo de .max-w-7xl) para añadir la tarjeta al final.
   */
  function findConfigTab() {
    var hm = document.getElementById('hmacMandatory');
    if (!hm) return null;
    var node = hm;
    while (node.parentElement && node.parentElement !== document.body) {
      if (node.parentElement.classList && node.parentElement.classList.contains('max-w-7xl')) return node;
      node = node.parentElement;
    }
    return hm.closest('.mx-6') || null;
  }

  // ---- avance de las conversaciones importadas ----
  var IMPORT_POLL_MS = 10000;
  var IMPORT_KEEP_MS = 7 * 86400000; // el resultado se ve 7 días
  var cardStops = []; // detienen las consultas de la tarjeta que está dibujada

  /**
   * Consulta `path` ahora y cada `ms` mientras `render(estado)` devuelva true, con la
   * tarjeta y la pestaña a la vista. Devuelve la función que vuelve a consultar ya.
   */
  function watchCard(card, path, ms, render) {
    var timer = null, busy = false, again = false, live = true;
    function check() {
      clearTimeout(timer);
      if (!live || busy || document.hidden) return;
      busy = true;
      api('GET', path).then(function (st) {
        live = render(st);
      }, function (e) {
        // un fallo suelto no borra lo que se ve; sin permiso o sin ruta no se insiste
        if (e.status === 401 || e.status === 403 || e.status === 404) live = false;
      }).then(function () {
        busy = false;
        if (again) { again = false; live = true; check(); return; }
        if (live) timer = setTimeout(function () { if (card.isConnected) check(); else stop(); }, ms);
      });
    }
    function onVisible() {
      if (!card.isConnected) return stop();
      if (document.hidden) clearTimeout(timer); else check();
    }
    function stop() {
      live = false;
      again = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    }
    document.addEventListener('visibilitychange', onVisible);
    cardStops.push(stop);
    check();
    // si hay una consulta en vuelo, su respuesta puede ser vieja: se repite al terminar
    return function () { if (busy) again = true; else { live = true; check(); } };
  }

  function whenText(ms) {
    var d = new Date(ms);
    var time = d.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    var day = d.toDateString() === new Date().toDateString() ? 'hoy' : d.toLocaleDateString('es', { day: 'numeric', month: 'short' });
    return day + ', ' + time;
  }

  /** Qué recuadro toca (o '' si ninguno). */
  function importKind(st, connected) {
    if (st.state === 'waiting') return connected ? 'waiting' : ''; // desconectado manda "Reconectar"
    if (st.state === 'running') return 'running';
    if (st.state !== 'done' && st.state !== 'interrupted') return '';
    return st.finishedAt && Date.now() - st.finishedAt < IMPORT_KEEP_MS ? st.state : '';
  }

  function importNodes(kind, st, count) {
    var line = function (kids) { return el('div', { class: 'astra-h' }, kids); };
    var head = function (icon, title, right) { return el('div', { class: 'astra-imp-head' }, [icon, el('span', { text: title }), right]); };
    var spin = function () { return el('span', { class: 'astra-sp', 'aria-hidden': 'true' }); };
    var note = function () {
      return line(['Entran como ', el('strong', { text: 'resueltas' }), ', para no llenarte la bandeja. Para verlas, elige «Resueltas» en el filtro de conversaciones. Si el contacto te escribe, la suya se reactiva sola.']);
    };
    var closeLine = function () { return line(['Puedes cerrar esta página: sigue sola.']); };
    var n = st.conversations;
    if (kind === 'waiting') return [head(spin(), 'Esperando tus conversaciones…'), line(['Tu celular las está preparando. Déjalo encendido y con internet.']), closeLine()];
    if (kind === 'running') return [head(spin(), 'Llegando tus conversaciones…', count), note(), closeLine()];
    if (kind === 'done') {
      if (!n) return [el('strong', { text: 'No llegaron conversaciones anteriores.' }), line(['Los mensajes nuevos entran normal.'])];
      return [head(el('span', { class: 'astra-on-t', 'aria-hidden': 'true', text: '✓' }), n === 1 ? 'Llegó 1 conversación' : 'Llegaron ' + n + ' conversaciones',
        el('span', { text: whenText(st.finishedAt) })), note()];
    }
    var lead = !n ? 'Pueden faltar conversaciones.' : (n === 1 ? 'Llegó 1' : 'Llegaron ' + n) + ' y pueden faltar otras.';
    return [
      el('span', { class: 'astra-alert-i', 'aria-hidden': 'true', text: '⚠' }),
      el('div', null, [
        el('strong', { text: 'Se cortó la llegada de tus conversaciones.' }),
        el('div', { text: lead + ' Los mensajes nuevos entran normal. Si necesitas las que faltan, contacta a soporte.' })
      ])
    ];
  }

  /** Dibuja el avance en `box` y lo consulta cada 10 s mientras estén llegando. */
  function watchImport(card, box, q, connected) {
    var shown = '';
    // el número cambia en cada consulta: fuera del anuncio del lector de pantalla
    var count = el('span', { 'aria-live': 'off' });
    watchCard(card, '/inbox/import-status' + q, IMPORT_POLL_MS, function (st) {
      var kind = importKind(st, connected());
      count.textContent = st.conversations ? st.conversations + ' hasta ahora' : '';
      if (kind !== shown) {
        shown = kind;
        box.textContent = '';
        box.className = kind === 'interrupted' ? 'astra-alert' : 'astra-imp';
        box.style.display = kind ? '' : 'none';
        if (kind) importNodes(kind, st, count).forEach(function (n) { box.appendChild(n); });
      }
      return st.state === 'waiting' || st.state === 'running';
    });
  }

  // ---- etiquetas de WhatsApp Business ----
  var LABELS_POLL_MS = 5000;

  function labelsResult(st) {
    var line = function (text) { return el('div', { class: 'astra-h', text: text }); };
    if (st.labels === 0) return [line('No encontramos etiquetas ni listas en este número. ¿Es WhatsApp Business?')];
    var existing = st.existing || 0, created = st.created || 0, total = existing + created;
    var failed = st.failed || 0;
    var head = total === 1 ? '1 contacto con sus etiquetas' : total + ' contactos con sus etiquetas';
    if (total) {
      head += ': ' + (total === 1 ? (existing ? 'ya estaba' : 'es nuevo')
        : existing + (existing === 1 ? ' ya estaba y ' : ' ya estaban y ') + created + (created === 1 ? ' es nuevo' : ' son nuevos'));
    }
    var conv = st.conversationsLabeled, out = st.withoutPhone;
    // updated ausente (CallFull anterior): no se sabe si hubo algo nuevo
    var convLine = st.updated === 0 ? (failed ? '' : 'No había etiquetas nuevas que añadir.')
      : !conv ? '' : conv === 1 ? 'También se etiquetó 1 conversación.' : 'También se etiquetaron ' + conv + ' conversaciones.';
    var icon = function () { return el('span', { class: failed ? 'astra-alert-i' : 'astra-on-t', 'aria-hidden': 'true', text: failed ? '⚠' : '✓' }); };
    var allFailed = failed && !total; // sin «0 contactos»: el ⚠ pasa al aviso
    return [
      allFailed ? null : el('div', { class: 'astra-imp-head' }, [icon(), el('span', { text: head + '.' })]),
      failed ? el('div', { class: 'astra-alert' }, [
        allFailed ? icon() : null,
        el('span', { text: (failed === 1 ? '1 contacto no se pudo etiquetar.' : failed + ' contactos no se pudieron etiquetar.') + ' Vuelve a tocar el botón.' })
      ]) : null,
      convLine ? line(convLine) : null,
      out ? line(out === 1 ? '1 chat quedó fuera: WhatsApp no nos dio su número.' : out + ' chats quedaron fuera: WhatsApp no nos dio su número.') : null,
      line((st.finishedAt ? 'Última vez: ' + whenText(st.finishedAt) + '. ' : '') + 'Si etiquetas más chats en el celular, vuelve a tocar el botón.')
    ];
  }

  function labelsProgress(st) {
    var contacts = st.stage === 'contacts';
    var tick = function () { return el('span', { class: 'astra-on-t', 'aria-hidden': 'true', text: '✓' }); };
    var spin = function () { return el('span', { class: 'astra-sp', 'aria-hidden': 'true' }); };
    var step = function (icon, title, right) { return el('div', { class: 'astra-imp-head' }, [icon, el('span', { text: title }), el('span', { text: right })]); };
    var nodes = [
      step(contacts ? tick() : spin(), '1. Lista de etiquetas', contacts && st.labels ? st.labels + (st.labels === 1 ? ' etiqueta' : ' etiquetas') : ''),
      step(contacts ? spin() : el('span', { style: 'width:14px' }), '2. Etiquetas de cada contacto', contacts && st.total ? st.done + ' de ' + st.total : '')
    ];
    if (contacts && st.total) {
      var pct = Math.min(100, Math.round(st.done * 100 / st.total));
      nodes.push(el('div', { class: 'astra-bar', role: 'progressbar', 'aria-label': 'Contactos sincronizados', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct) }, [el('div', { style: 'width:' + pct + '%' })]));
    }
    nodes.push(el('div', { class: 'astra-h', text: 'Puede tardar varios minutos. Puedes cerrar esta página: sigue sola.' }));
    return nodes;
  }

  /** Confirmar antes de copiar las etiquetas: puede despertar automatizaciones del cliente. */
  function openLabelsSync(accountId, inboxId, refresh) {
    if (modal) return;
    openFixed(accountId, 'Sincronizar etiquetas');
    var owner = modal;
    var err = el('div', { class: 'astra-err', role: 'alert', style: 'display:none' });
    var yes = el('button', { class: 'astra-b astra-pri', type: 'button', text: 'Sincronizar etiquetas' });
    var no = el('button', { class: 'astra-b', type: 'button', text: 'Cancelar', onclick: closeModal });
    yes.addEventListener('click', function () {
      yes.disabled = true; no.disabled = true; owner.canEsc = false; err.style.display = 'none';
      api('POST', '/inbox/labels-sync', { accountId: accountId, inboxId: inboxId }).then(function () {
        if (modal === owner) closeModal();
        refresh();
      }, function (e) {
        refresh();
        if (modal !== owner) return;
        no.disabled = false; owner.canEsc = true;
        yes.disabled = e.status === 409; // cambió la situación: hay que cerrar y mirar la tarjeta
        err.textContent = e.message; err.style.display = '';
      });
    });
    setBox([
      el('h2', { text: '¿Sincronizar las etiquetas de WhatsApp?' }),
      el('p', { text: 'Cada contacto recibirá las etiquetas (o listas) que tiene en tu WhatsApp, y también su conversación más reciente, si ya existe. Los contactos que no estén en el CRM se crearán.' }),
      el('p', { text: 'No se borra nada. Con muchos contactos puede tardar varios minutos.' }),
      el('div', { class: 'astra-alert' }, [
        el('span', { class: 'astra-alert-i', 'aria-hidden': 'true', text: '⚠' }),
        el('div', null, [
          el('strong', { text: 'Tus automatizaciones pueden volver a iniciarse' }),
          ' y escribir a tus clientes. Pasa con las que usan alguna de estas etiquetas y con las que empiezan con «Conversación actualizada», aunque no usen etiquetas. Para evitarlo, desactívalas primero.'
        ])
      ]),
      err,
      el('div', { class: 'astra-row' }, [no, yes])
    ], true);
  }

  /** Globo de ayuda que abre y cierra con clic; un clic fuera o Escape también lo cierran. */
  function helpTip(id, label, content) {
    var btn = el('button', { type: 'button', 'aria-label': label, 'aria-expanded': 'false', 'aria-controls': id, text: 'ⓘ' });
    var wrap = el('span', { class: 'astra-tip-w' }, [btn, el('span', { class: 'astra-tip', id: id }, content)]);
    // pointerdown: en iPhone un toque sobre texto no llega como clic; click: activar otro botón con el teclado
    var events = ['pointerdown', 'click', 'keydown'];
    function toggle(open) {
      btn.setAttribute('aria-expanded', String(open));
      events.forEach(function (type) { document[open ? 'addEventListener' : 'removeEventListener'](type, dismiss, true); });
    }
    function dismiss(e) {
      if (e.type !== 'keydown') {
        if (!wrap.contains(e.target)) toggle(false);
        return;
      }
      if (e.key !== 'Escape') return;
      if (wrap.isConnected) e.stopPropagation();
      toggle(false);
    }
    btn.addEventListener('click', function () { toggle(btn.getAttribute('aria-expanded') !== 'true'); });
    return wrap;
  }

  /** Sección de etiquetas: oculta hasta que CallFull responde con un estado (sin la ruta no sale). */
  function labelsSection(card, accountId, inboxId, q, connected) {
    var tip = helpTip('astra-labels-tip', 'Más sobre las etiquetas', [
      el('strong', { text: 'Se copian de WhatsApp al CRM, no al revés.' }),
      ' Lo que cambies en el CRM no pasa al celular.'
    ].concat([
      'Solo funciona con WhatsApp Business.',
      'Solo suma: las etiquetas que ya tenías en el CRM se conservan.',
      'Se etiqueta la conversación más reciente de esta bandeja, esté abierta o resuelta. Puede subir en tu lista.',
      'Los contactos nuevos llegan con nombre, número y etiquetas, sin conversación.',
      'Los nombres se ajustan: «Cliente VIP» queda «cliente_vip».',
      'Los grupos no se incluyen.'
    ].map(function (t) { return el('span', { style: 'display:block', text: '• ' + t }); })));
    var btn = el('button', { class: 'astra-b', type: 'button', text: 'Sincronizar etiquetas' });
    var why = el('span', { class: 'astra-h', role: 'status', style: 'margin-top:0' });
    var box = el('div', { style: 'display:none' });
    var section = el('div', { class: 'astra-lb', 'data-astra-labels': '1', style: 'display:none' }, [
      el('h3', null, ['Etiquetas de WhatsApp Business', tip]),
      el('div', { class: 'astra-h' }, [
        'Copia tus etiquetas de WhatsApp (en algunos celulares se llaman «Listas») y se las añade a cada contacto del CRM y a su conversación más reciente. ',
        el('strong', { text: 'Si un contacto no existe, lo crea.' })
      ]),
      el('div', { class: 'astra-inrow' }, [btn, why]),
      box
    ]);
    var refresh = watchCard(card, '/inbox/labels-sync' + q, LABELS_POLL_MS, function (st) {
      var s = st.state;
      section.style.display = s === 'none' ? 'none' : '';
      // una sincronización en marcha sigue aunque el número se desconecte
      var off = s !== 'running' && (s === 'offline' || !connected());
      btn.disabled = off || s === 'running' || s === 'waiting_import';
      var text = s === 'running' ? 'Sincronizando…'
        : off ? 'Primero reconecta el número.'
        : s === 'waiting_import' ? 'Primero tienen que terminar de llegar tus conversaciones.'
        : s === 'done' && st.labels !== 0 && !st.failed ? 'Listo ✓' : '';
      if (why.textContent !== text) why.textContent = text;
      var nodes = s === 'running' ? labelsProgress(st)
        : s === 'done' ? labelsResult(st)
        : s === 'failed' ? [el('span', { class: 'astra-alert-i', 'aria-hidden': 'true', text: '⚠' }), el('span', { text: st.reason || 'No se pudieron sincronizar las etiquetas. Inténtalo de nuevo.' })]
        : [];
      box.textContent = '';
      box.className = s === 'failed' ? 'astra-alert' : 'astra-imp astra-ind';
      box.style.display = nodes.length ? '' : 'none';
      nodes.forEach(function (n) { if (n) box.appendChild(n); });
      return s === 'running' || s === 'waiting_import';
    });
    btn.addEventListener('click', function () { openLabelsSync(accountId, inboxId, refresh); });
    return section;
  }

  function buildInboxCard(accountId, inboxId, data) {
    var card = el('div', { class: 'astra-md astra-inline' + (isDark() ? ' astra-dark' : '') });
    card.setAttribute(INBOX_ATTR, accountId + '/' + inboxId);
    var q = '?accountId=' + accountId + '&inboxId=' + inboxId;

    // ---- opciones ----
    var pill = el('span', {
      class: 'astra-pill ' + (data.connected ? 'astra-on-t' : 'astra-off-t'),
      text: data.connected ? 'Conectado' + (data.phone ? ' · +' + data.phone : '') : 'Desconectado'
    });
    var connBtn = el('button', {
      class: 'astra-b' + (data.connected ? '' : ' astra-pri'), type: 'button', text: data.connected ? 'Desconectar' : 'Reconectar',
      style: 'margin-left:10px;padding:2px 12px;font-size:12px',
      onclick: function () { (data.connected ? openDisconnect : openReconnect)(accountId, inboxId); }
    });
    var problem = data.problem ? el('div', { class: 'astra-alert', role: 'alert' }, [
      el('span', { class: 'astra-alert-i', 'aria-hidden': 'true', text: '⚠' }),
      el('span', { text: 'Hay un problema con la conexión de este número. Contacta a soporte.' })
    ]) : null;
    var imported = el('div', { role: 'status', 'data-astra-import': '1', style: 'display:none' });
    var rec = el('input', { type: 'checkbox' }); rec.checked = !!data.recording;
    var mirror = el('input', { type: 'checkbox' }); mirror.checked = !!data.mirrorApi;
    var groups = el('input', { type: 'checkbox' }); groups.checked = !!data.groups;
    var ticks = el('input', { type: 'checkbox' }); ticks.checked = !!data.readReceipts;
    var hist = el('input', { type: 'checkbox' }); hist.checked = !!data.importHistory;
    var days = daysSelect('astra-inbox-days', data.importHistoryDays || 30);
    var saved = el('div', { class: 'astra-saved' });
    // lo que se escribe desde el celular: una de tres opciones
    var curMode = DEVICE_MODES.some(function (o) { return o.value === data.deviceMode; }) ? data.deviceMode : 'open';
    var modeRadios = [];
    var modeBox = el('div', { class: 'astra-modes' });
    DEVICE_MODES.forEach(function (o) {
      var r = el('input', { type: 'radio', name: 'astra-devmode-' + inboxId, value: o.value });
      r.checked = o.value === curMode;
      r.addEventListener('change', function () {
        if (!r.checked) return;
        var prev = curMode;
        curMode = o.value;
        save({ deviceMode: o.value }, function () {
          curMode = prev;
          modeRadios.forEach(function (x) { x.checked = x.value === prev; });
        });
      });
      modeRadios.push(r);
      modeBox.appendChild(el('label', { class: 'astra-ck' }, [r, o.label]));
      modeBox.appendChild(el('div', { class: 'astra-h astra-ind', text: o.hint }));
    });
    if (!data.deviceBot) {
      modeBox.appendChild(el('div', { class: 'astra-h astra-err', text: 'No se pudo preparar el bot "' + DEVICE_BOT_LABEL + '" en esta cuenta: los mensajes del celular pueden abrir conversaciones que atiende Captain aunque elijas "sin cambiar el estado".' }));
    }
    // cuando el cliente elimina un mensaje: una de dos opciones
    var curDel = DELETE_MODES.some(function (o) { return o.value === data.contactDelete; }) ? data.contactDelete : 'note';
    var delRadios = [];
    var delBox = el('div', { class: 'astra-modes' });
    DELETE_MODES.forEach(function (o) {
      var r = el('input', { type: 'radio', name: 'astra-delmode-' + inboxId, value: o.value });
      r.checked = o.value === curDel;
      r.addEventListener('change', function () {
        if (!r.checked) return;
        var prev = curDel;
        curDel = o.value;
        save({ contactDelete: o.value }, function () {
          curDel = prev;
          delRadios.forEach(function (x) { x.checked = x.value === prev; });
        });
      });
      delRadios.push(r);
      delBox.appendChild(el('label', { class: 'astra-ck' }, [r, o.label]));
    });
    delBox.appendChild(el('div', { class: 'astra-h astra-ind', text: DELETE_HINT }));
    // conversaciones nuevas: abiertas o pendientes (Captain)
    var curConv = CONV_MODES.some(function (o) { return o.value === data.conversationStatus; }) ? data.conversationStatus : 'open';
    var convRadios = [];
    var convBox = el('div', { class: 'astra-modes' });
    CONV_MODES.forEach(function (o) {
      var r = el('input', { type: 'radio', name: 'astra-convmode-' + inboxId, value: o.value });
      r.checked = o.value === curConv;
      r.addEventListener('change', function () {
        if (!r.checked) return;
        var prev = curConv;
        curConv = o.value;
        save({ conversationStatus: o.value }, function () {
          curConv = prev;
          convRadios.forEach(function (x) { x.checked = x.value === prev; });
        });
      });
      convRadios.push(r);
      convBox.appendChild(el('label', { class: 'astra-ck' }, [r, o.label]));
    });
    convBox.appendChild(el('div', { class: 'astra-h astra-ind', text: CONV_HINT }));
    // archivar en WhatsApp <-> resolver en el CRM
    var curArch = ARCHIVE_MODES.some(function (o) { return o.value === data.archiveSync; }) ? data.archiveSync : 'off';
    var archRadios = [];
    var archBox = el('div', { class: 'astra-modes' });
    ARCHIVE_MODES.forEach(function (o) {
      var r = el('input', { type: 'radio', name: 'astra-archmode-' + inboxId, value: o.value });
      r.checked = o.value === curArch;
      r.addEventListener('change', function () {
        if (!r.checked) return;
        var prev = curArch;
        curArch = o.value;
        save({ archiveSync: o.value }, function () {
          curArch = prev;
          archRadios.forEach(function (x) { x.checked = x.value === prev; });
        });
      });
      archRadios.push(r);
      archBox.appendChild(el('label', { class: 'astra-ck' }, [r, o.label]));
    });
    archBox.appendChild(el('div', { class: 'astra-h astra-ind', text: ARCHIVE_HINT }));
    var readAll = el('input', { type: 'checkbox' }); readAll.checked = !!data.readMessages;
    var online = el('input', { type: 'checkbox' }); online.checked = !!data.alwaysOnline;
    var inputs = [rec, ticks, mirror, groups, hist, days, readAll, online].concat(modeRadios, delRadios, convRadios, archRadios);

    function save(patch, revert) {
      inputs.forEach(function (n) { n.disabled = true; });
      saved.className = 'astra-saved'; saved.textContent = 'Guardando…';
      patch.accountId = accountId; patch.inboxId = inboxId;
      api('PUT', '/inbox/settings', patch).then(function (d) {
        data = d; inboxState.data = d;
        saved.textContent = 'Guardado ✓';
      }, function (e) {
        revert();
        saved.className = 'astra-saved astra-err'; saved.textContent = e.message;
      }).then(function () { inputs.forEach(function (n) { n.disabled = false; }); });
    }
    rec.addEventListener('change', function () { save({ recording: rec.checked }, function () { rec.checked = !rec.checked; }); });
    mirror.addEventListener('change', function () { save({ mirrorApi: mirror.checked }, function () { mirror.checked = !mirror.checked; }); });
    groups.addEventListener('change', function () { save({ groups: groups.checked }, function () { groups.checked = !groups.checked; }); });
    ticks.addEventListener('change', function () { save({ readReceipts: ticks.checked }, function () { ticks.checked = !ticks.checked; }); });
    readAll.addEventListener('change', function () { save({ readMessages: readAll.checked }, function () { readAll.checked = !readAll.checked; }); });
    online.addEventListener('change', function () { save({ alwaysOnline: online.checked }, function () { online.checked = !online.checked; }); });
    hist.addEventListener('change', function () {
      save({ importHistory: hist.checked, importHistoryDays: Number(days.value) }, function () { hist.checked = !hist.checked; });
    });
    var prevDays = days.value;
    days.addEventListener('change', function () {
      var nv = days.value;
      save({ importHistoryDays: Number(nv) }, function () { days.value = prevDays; });
      prevDays = nv;
    });

    // ---- MCP ----
    var keysBox = el('div');
    var created = el('div');
    var keyName = el('input', { type: 'text', maxlength: '60', placeholder: 'Nombre de la llave (ej. Asistente de ventas)' });
    var ro = el('input', { type: 'checkbox' });
    var mcpErr = el('div', { class: 'astra-err', style: 'display:none' });
    var createBtn = el('button', { class: 'astra-b astra-pri', type: 'button', text: 'Crear llave' });
    var accept = el('input', { type: 'checkbox' });
    var avisoUrl = PROV + '/aviso-ia';
    var createBox = el('div', null, [
      el('div', { class: 'astra-warn' }, [
        el('strong', { text: 'Importante: ' }),
        'una IA conectada a tu número puede enviar mensajes por ti. El envío masivo o a personas que no te escribieron puede hacer que WhatsApp bloquee el número de forma permanente. ',
        el('a', { href: avisoUrl, target: '_blank', rel: 'noopener noreferrer', text: 'Lee el aviso de uso responsable', style: 'color:var(--a-ac);font-weight:500' }),
        '.'
      ]),
      el('label', { class: 'astra-ck' }, [accept, 'Leí y acepto el aviso de uso responsable de IA.']),
      el('div', { class: 'astra-inrow' }, [keyName, el('label', { class: 'astra-ck', style: 'margin-top:0' }, [ro, 'Solo lectura']), createBtn])
    ]);
    createBtn.disabled = true;
    accept.addEventListener('change', function () { createBtn.disabled = !accept.checked; });

    function loadKeys() {
      keysBox.textContent = '';
      keysBox.appendChild(el('div', { class: 'astra-wait' }, [el('span', { class: 'astra-sp' }), 'Cargando…']));
      api('GET', '/inbox/mcp-keys' + q).then(function (r) {
        keysBox.textContent = '';
        var full = r.keys.length >= (r.max || 1);
        createBox.style.display = full ? 'none' : '';
        if (!r.keys.length) return;
        var tb = el('tbody');
        r.keys.forEach(function (k) {
          tb.appendChild(el('tr', null, [
            el('td', { text: k.name || '—' }),
            el('td', null, [el('code', { text: (k.prefix || '') + '…' })]),
            el('td', { text: k.readOnly ? 'Solo lectura' : 'Lectura y envío' }),
            el('td', { text: fmtDate(k.lastUsedAt) })
          ]));
        });
        keysBox.appendChild(el('table', { class: 'astra-keys' }, [
          el('thead', null, [el('tr', null, [el('th', { text: 'Llave de IA' }), el('th', { text: 'Inicio' }), el('th', { text: 'Permiso' }), el('th', { text: 'Último uso' })])]),
          tb
        ]));
        if (full) {
          keysBox.appendChild(el('div', { class: 'astra-h', style: 'margin-top:8px', text: 'Esta bandeja ya tiene su llave de IA. Si la perdiste o crees que se filtró, contacta a soporte para revocarla; después podrás crear una nueva.' }));
        }
      }, function (e) {
        keysBox.textContent = '';
        keysBox.appendChild(el('div', { class: 'astra-err', text: e.message }));
      });
    }

    createBtn.addEventListener('click', function () {
      mcpErr.style.display = 'none';
      if (!accept.checked) return;
      createBtn.disabled = true;
      api('POST', '/inbox/mcp-keys', { accountId: accountId, inboxId: inboxId, name: keyName.value.trim(), readOnly: ro.checked })
        .then(function (r) {
          keyName.value = ''; ro.checked = false;
          var cUrl = el('button', { class: 'astra-b astra-pri', type: 'button', text: 'Copiar URL' });
          var cKey = el('button', { class: 'astra-b', type: 'button', text: 'Copiar solo la llave' });
          var hide = el('button', { class: 'astra-b', type: 'button', text: 'Ya la guardé' });
          cUrl.addEventListener('click', function () { copyText(r.url, cUrl); });
          cKey.addEventListener('click', function () { copyText(r.secret, cKey); });
          hide.addEventListener('click', function () { created.textContent = ''; });
          created.textContent = '';
          created.appendChild(el('div', { class: 'astra-warn' }, [
            el('strong', { text: 'Llave creada. Cópiala ahora y guárdala en un lugar seguro: no podrás volver a verla ni crear otra.' }),
            el('div', { class: 'astra-secret', text: r.url }),
            el('div', { class: 'astra-h', text: 'Si tu IA pide servidor y llave por separado: servidor ' + r.endpoint + ' con el encabezado "Authorization: Bearer <llave>".' }),
            el('div', { class: 'astra-inrow' }, [cUrl, cKey, hide])
          ]));
          loadKeys();
        }, function (e) { mcpErr.textContent = e.message; mcpErr.style.display = ''; })
        .then(function () { createBtn.disabled = !accept.checked; });
    });

    [
      el('h2', null, ['WhatsApp + Llamadas', pill, connBtn]),
      el('p', { text: 'Opciones de esta bandeja en AstraCalls. Los cambios se guardan al instante.' }),
      problem,
      imported,
      el('label', { class: 'astra-ck' }, [rec, 'Grabar llamadas']),
      el('label', { class: 'astra-ck' }, [ticks, 'Mostrar checks de entregado y leído']),
      el('div', { class: 'astra-h astra-ind', text: 'Tus mensajes muestran cuándo le llegaron al cliente y cuándo los leyó. Si un mensaje no sale, verás el motivo y podrás reenviarlo.' }),
      el('div', { class: 'astra-sub', text: 'Las conversaciones nuevas entran como:' }),
      convBox,
      el('div', { class: 'astra-sub', text: 'Al archivar un chat en WhatsApp:' }),
      archBox,
      el('div', { class: 'astra-sub', text: 'Lo que escribes desde el celular entra:' }),
      modeBox,
      el('div', { class: 'astra-sub', text: 'Cuando el cliente elimina un mensaje en WhatsApp:' }),
      delBox,
      el('label', { class: 'astra-ck' }, [mirror, 'Mostrar en el CRM los mensajes enviados por API (ej. n8n)']),
      el('div', { class: 'astra-h astra-ind', text: MIRROR_HINT }),
      el('label', { class: 'astra-ck' }, [groups, GROUPS_LABEL]),
      el('div', { class: 'astra-h astra-ind', text: GROUPS_HINT }),
      el('label', { class: 'astra-ck' }, [readAll, 'Leer mensajes automáticamente']),
      el('div', { class: 'astra-h astra-ind', text: READ_HINT }),
      el('label', { class: 'astra-ck' }, [online, 'Siempre en línea']),
      el('div', { class: 'astra-h astra-ind', text: ONLINE_HINT }),
      el('label', { class: 'astra-ck' }, [hist, 'Importar conversaciones anteriores de los últimos', days]),
      el('div', { class: 'astra-h astra-ind', text: 'Se usa al vincular el número por primera vez. Si lo reconectas, entran solo los mensajes que faltan desde la última conexión.' }),
      saved,
      labelsSection(card, accountId, inboxId, q, function () { return data.connected; }),
      el('h3', { text: 'Conectar tu IA (MCP)' }),
      el('p', { text: 'Crea una llave para que un asistente de IA (Claude, ChatGPT, n8n…) use este número: leer y enviar mensajes, ver contactos y hacer llamadas. La llave solo da acceso a este número y no permite desconectarlo ni cambiar su configuración. Guárdala en un lugar seguro: solo se muestra una vez y cada bandeja tiene una sola llave.' }),
      el('div', { class: 'astra-h', text: 'Servidor MCP: ' + (data.mcpEndpoint || '') }),
      createBox,
      mcpErr,
      created,
      keysBox
    ].forEach(function (n) { if (n) card.appendChild(n); });
    loadKeys();
    watchImport(card, imported, q, function () { return data.connected; });
    return card;
  }

  /**
   * Bandeja API todavía sin conectar (p. ej. la de Evolution): explica qué cambia y
   * qué se mantiene, y abre el mismo modal de "Añadir entrada" con esta bandeja elegida.
   */
  function buildConnectCard(accountId, inboxId, info) {
    var card = el('div', { class: 'astra-md astra-inline' + (isDark() ? ' astra-dark' : '') });
    card.setAttribute(INBOX_ATTR, accountId + '/' + inboxId);
    card.setAttribute('data-astra-connect', '1');
    var list = function (items) { return el('ul', { class: 'astra-list' }, items.map(function (t) { return el('li', { text: t }); })); };
    var go = el('button', { class: 'astra-b astra-pri', type: 'button', text: 'Conectar este número' });
    go.addEventListener('click', function () { openModal(accountId, { existingInboxId: inboxId, lockExisting: true }); });
    var nodes = [
      el('h2', null, ['WhatsApp + Llamadas', el('span', { class: 'astra-pill astra-off-t', text: 'Sin conectar' })]),
      el('p', { text: 'Conecta el número de esta bandeja a WhatsApp + Llamadas. Es lo mismo que "Añadir entrada → WhatsApp + Llamadas → Usar una bandeja existente".' })
    ];
    if (info.otherProvider) {
      nodes.push(el('div', { class: 'astra-alert', role: 'alert' }, [
        el('span', { class: 'astra-alert-i', 'aria-hidden': 'true', text: '⚠' }),
        el('span', { text: 'Esta bandeja hoy recibe los mensajes desde otro proveedor. Al vincular el número, esa conexión se cierra sola y deja de funcionar allí. No se puede deshacer.' })
      ]));
    }
    nodes.push(
      el('div', { class: 'astra-sub', text: 'Se mantiene:' }),
      list([
        'El historial de conversaciones y los contactos.',
        'El nombre de la bandeja, sus agentes y equipos.',
        'Las automatizaciones, etiquetas, macros y el asistente de Captain conectado.'
      ]),
      el('div', { class: 'astra-sub', text: 'Cambia:' }),
      list([
        'Los mensajes de WhatsApp entran y salen por WhatsApp + Llamadas (el CRM queda como un dispositivo vinculado más; el celular sigue funcionando).',
        'Se suman las llamadas de WhatsApp desde el CRM, con grabación opcional.',
        'No se importan conversaciones: el historial ya está en el CRM.',
        'Al terminar, aquí mismo aparecen las opciones de la bandeja.'
      ]),
      el('div', { class: 'astra-sub', text: 'Antes de empezar:' }),
      list([
        'Ten a mano el celular del número para escanear el QR.',
        'Revisa que tenga un espacio libre en "Dispositivos vinculados" de WhatsApp.',
        'Si cancelas o no se vincula, la bandeja queda como estaba.'
      ]),
      el('div', { class: 'astra-row', style: 'justify-content:flex-start' }, [go])
    );
    nodes.forEach(function (n) { card.appendChild(n); });
    return card;
  }

  function removeInboxCards() {
    cardStops.forEach(function (stop) { stop(); });
    cardStops = [];
    Array.prototype.slice.call(document.querySelectorAll('[' + INBOX_ATTR + ']')).forEach(function (n) { if (n.parentNode) n.parentNode.removeChild(n); });
  }

  /** Vuelve a pedir y dibujar la tarjeta de la bandeja (cambió el estado de la conexión). */
  function reloadInboxCard() {
    removeInboxCards();
    inboxState = { key: '', status: '', data: null };
    schedule();
  }

  function tryInjectInbox() {
    var m = location.pathname.match(INBOX_RE);
    if (!m) { removeInboxCards(); inboxState = { key: '', status: '', data: null }; return; }
    var accountId = Number(m[1]), inboxId = Number(m[2]), key = accountId + '/' + inboxId;
    var tab = findConfigTab(); // solo existe en la pestaña "Configuración" de una bandeja API
    if (!tab) { removeInboxCards(); return; }
    if (inboxState.key !== key) {
      inboxState = { key: key, status: 'loading', data: null };
      api('GET', '/inbox/settings?accountId=' + accountId + '&inboxId=' + inboxId).then(function (d) {
        if (inboxState.key !== key) return;
        inboxState.status = d && d.managed ? 'managed' : 'unmanaged';
        inboxState.data = d;
        schedule();
      }, function (e) {
        if (inboxState.key !== key) return;
        inboxState.status = 'unmanaged'; // sin sesión, sin permiso o error: no mostrar nada
        if (!e || e.code !== 'not_managed') return;
        // no conectada: ¿es una bandeja API que se puede conectar? (solo administradores)
        api('GET', '/inbox/available?accountId=' + accountId).then(function (r) {
          if (inboxState.key !== key) return;
          var ib = ((r && r.inboxes) || []).filter(function (x) { return Number(x.id) === inboxId; })[0];
          if (!ib) return;
          inboxState.status = 'connectable';
          inboxState.data = ib;
          schedule();
        }, function () { /* sin permiso o error: no mostrar nada */ });
      });
      return;
    }
    if (inboxState.status !== 'managed' && inboxState.status !== 'connectable') return;
    var existing = document.querySelector('[' + INBOX_ATTR + ']');
    if (existing && existing.getAttribute(INBOX_ATTR) === key && tab.contains(existing)) return;
    removeInboxCards();
    ensureStyle();
    tab.appendChild(inboxState.status === 'managed'
      ? buildInboxCard(accountId, inboxId, inboxState.data) // al final de "Configuración"
      : buildConnectCard(accountId, inboxId, inboxState.data));
  }

  // ======================================================================
  //  Integraciones: tarjeta "Integración Meta Ads" (de la cuenta)
  // ======================================================================
  var CAPI_RE = /^\/app\/accounts\/(\d+)\/settings\/integrations\/?$/;
  var CAPI_ATTR = 'data-astra-capi';
  var capiState = { acct: 0, status: '', data: null };
  var CAPI_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5"/><path d="M15.5 8.5L21 3M18 3h3v3"/></svg>';
  var CAPI_DESC = 'Guarda en cada conversación el anuncio de Facebook o Instagram por el que llegó el contacto, para avisarle a Meta quién compró y que tus anuncios busquen más clientes así.';

  function findIntegrationsGrid() {
    var imgs = document.querySelectorAll('img[src*="/dashboard/images/integrations/"]');
    for (var i = 0; i < imgs.length; i++) {
      var n = imgs[i];
      while (n && n.parentElement && n.parentElement !== document.body) {
        var parent = n.parentElement, cards = 0;
        for (var j = 0; j < parent.children.length; j++) {
          if (parent.children[j].querySelector('img[src*="/dashboard/images/integrations/"]')) cards++;
        }
        if (cards >= 3) return parent;
        n = parent;
      }
    }
    return null;
  }

  function cardLabel(card) {
    var img = card.querySelector('img');
    var header = img && img.parentElement && img.parentElement.parentElement;
    return header && header.children.length > 1 ? header.children[1] : null;
  }

  function isEnabledLabel(lab) {
    return !!lab && /teal|green/.test(lab.className + ' ' + lab.innerHTML);
  }

  function buildCapiCard(grid, accountId, enabled) {
    var tpl = null, any = null, i;
    for (i = 0; i < grid.children.length; i++) {
      var c = grid.children[i];
      if (c.hasAttribute(CAPI_ATTR) || !c.querySelector('img') || !c.querySelector('p')) continue;
      if (!any) any = c;
      if (isEnabledLabel(cardLabel(c)) === enabled) { tpl = c; break; }
    }
    tpl = tpl || any;
    if (!tpl) return null;
    var card = tpl.cloneNode(true);
    card.setAttribute(CAPI_ATTR, String(accountId));
    var imgs = card.querySelectorAll('img');
    var logoBox = imgs[0] && imgs[0].parentElement;
    if (logoBox) {
      logoBox.textContent = '';
      var ic = el('div', { style: 'width:48px;height:48px;border-radius:8px;display:flex;align-items:center;justify-content:center;border:1px solid rgba(127,127,127,.25)' });
      ic.insertAdjacentHTML('beforeend', CAPI_ICON);
      logoBox.appendChild(ic);
    }
    var lab = cardLabel(card);
    if (lab) {
      var leaf = lab;
      while (leaf.children && leaf.children.length === 1) leaf = leaf.children[0];
      if (leaf.children && leaf.children.length === 0) leaf.textContent = enabled ? 'Activado' : 'Deshabilitado';
    }
    var name = card.querySelector('.text-heading-3') || (function () {
      var sp = card.querySelectorAll('span');
      for (var k = 0; k < sp.length; k++) if (!lab || !lab.contains(sp[k])) return sp[k];
      return null;
    })();
    if (name) name.textContent = META_TITLE;
    var p = card.querySelector('p');
    if (p) p.textContent = CAPI_DESC;
    Array.prototype.slice.call(card.querySelectorAll('a')).forEach(function (a) {
      a.setAttribute('href', '#');
      a.addEventListener('click', function (ev) { ev.preventDefault(); ev.stopPropagation(); openCapiModal(accountId); });
    });
    return card;
  }

  function removeCapiCards() {
    Array.prototype.slice.call(document.querySelectorAll('[' + CAPI_ATTR + ']')).forEach(function (n) { if (n.parentNode) n.parentNode.removeChild(n); });
  }

  function loadCapi(accountId) {
    capiState = { acct: accountId, status: 'loading', data: null };
    api('GET', '/account/capi?accountId=' + accountId).then(function (d) {
      if (capiState.acct !== accountId) return;
      capiState.status = 'ok'; capiState.data = d;
      removeCapiCards(); schedule();
    }, function () {
      if (capiState.acct !== accountId) return;
      capiState.status = 'hidden'; // no es administrador o hubo un error: no se muestra
    });
  }

  function tryInjectCapi() {
    var m = location.pathname.match(CAPI_RE);
    if (!m) { removeCapiCards(); if (capiState.acct) capiState = { acct: 0, status: '', data: null }; return; }
    var accountId = Number(m[1]);
    if (capiState.acct !== accountId) { loadCapi(accountId); return; }
    if (capiState.status !== 'ok') return;
    var grid = findIntegrationsGrid();
    if (!grid || grid.querySelector('[' + CAPI_ATTR + ']')) return;
    removeCapiCards();
    var card = buildCapiCard(grid, accountId, !!capiState.data.ads);
    if (card) grid.appendChild(card);
  }

  function openCapiModal(accountId) {
    if (modal) return;
    var ov = el('div', { class: 'astra-ov', role: 'dialog', 'aria-modal': 'true', 'aria-label': META_TITLE });
    var box = el('div', { class: 'astra-md' + (isDark() ? ' astra-dark' : '') });
    ov.appendChild(box);
    ov.addEventListener('click', function (e) { if (e.target === ov && modal && modal.canEsc) closeModal(); });
    ensureStyle();
    document.body.appendChild(ov);
    modal = { root: ov, box: box, accountId: accountId, stopped: false, timer: null };
    modal.onKey = function (e) { if (e.key === 'Escape' && modal && modal.canEsc) { e.stopPropagation(); closeModal(); } };
    document.addEventListener('keydown', modal.onKey, true);
    renderCapi(capiState.data || { ads: false, capiReady: false, attributes: [] });
  }

  function renderCapi(d) {
    var err = el('div', { class: 'astra-err', style: 'display:none' });
    var attrs = d.attributes || [];
    var adAttrs = attrs.filter(function (a) { return a.key !== 'monto'; });
    var close = el('button', { class: 'astra-b', type: 'button', text: 'Cerrar', onclick: closeModal });

    // marcar aplica el cambio; si falla, se desmarca y se muestra el error
    function applyOnCheck(ck, path, status) {
      ck.addEventListener('change', function () {
        if (!ck.checked) return;
        ck.disabled = true; close.disabled = true; status.textContent = 'Activando…'; err.style.display = 'none';
        modal.canEsc = false;
        api('POST', path, { accountId: modal.accountId }).then(function (r) {
          capiState.data = r; removeCapiCards(); schedule();
          if (modal) renderCapi(r);
        }, function (e) {
          if (!modal) return;
          modal.canEsc = true;
          ck.checked = false; ck.disabled = false; close.disabled = false; status.textContent = '';
          err.textContent = e.message; err.style.display = '';
        });
      });
    }
    // desmarcar una casilla activa no cambia nada todavía: abre la confirmación en la misma tarjeta
    function confirmOnUncheck(ck, path, text, box, status) {
      ck.addEventListener('change', function () {
        if (ck.checked) return;
        ck.checked = true; err.style.display = 'none';
        while (box.firstChild) box.removeChild(box.firstChild);
        var yes = el('button', { class: 'astra-b astra-pri', type: 'button', text: 'Desactivar' });
        var no = el('button', { class: 'astra-b', type: 'button', text: 'Cancelar' });
        no.addEventListener('click', function () { while (box.firstChild) box.removeChild(box.firstChild); });
        yes.addEventListener('click', function () {
          yes.disabled = true; no.disabled = true; ck.disabled = true; close.disabled = true;
          status.textContent = 'Desactivando…'; err.style.display = 'none';
          modal.canEsc = false;
          api('POST', path, { accountId: modal.accountId }).then(function (r) {
            capiState.data = r; removeCapiCards(); schedule();
            if (modal) { modal.canEsc = true; renderCapi(r); }
          }, function (e) {
            if (!modal) return;
            modal.canEsc = true;
            yes.disabled = false; no.disabled = false; ck.disabled = false; close.disabled = false; status.textContent = '';
            err.textContent = e.message; err.style.display = '';
          });
        });
        box.appendChild(el('div', { class: 'astra-h astra-ind', style: 'margin-top:6px', text: text }));
        box.appendChild(el('div', { class: 'astra-row astra-ind', style: 'margin-top:8px;justify-content:flex-start' }, [yes, no]));
      });
    }

    // ---- casilla 1: anuncios (no activa CAPI) ----
    // Con CAPI activo no se puede desactivar. Si llega CAPI activo con atributos del anuncio
    // incompletos, la casilla sigue marcable para crear los que faltan.
    var adsCk = el('input', { type: 'checkbox', id: 'astra-ads-acct' });
    adsCk.checked = !!d.ads; adsCk.disabled = !!(d.ads && d.capiReady);
    var adsSt = el('span', { class: 'astra-h' });
    var adsBox = el('div');
    if (d.ads && !d.capiReady) {
      confirmOnUncheck(adsCk, '/account/ads/off', 'Las conversaciones nuevas no guardarán los datos del anuncio. Lo que ya está guardado no se borra. Puede tardar unos minutos.', adsBox, adsSt);
    } else {
      applyOnCheck(adsCk, '/account/ads', adsSt);
    }
    var adsNote = d.ads ? (d.capiReady ? 'La API de conversiones necesita los anuncios activos.' : 'Activado.')
      : (d.capiReady ? 'Faltan atributos del anuncio: marca la casilla para crearlos.' : ADS_HINT);
    var list = el('ul', { style: 'margin:8px 0 0;padding-left:20px;color:var(--a-mut)' });
    adAttrs.forEach(function (a) {
      list.appendChild(el('li', null, [a.name + ' ', el('code', { text: a.key }), a.present ? ' ✓' : '']));
    });

    // ---- casilla 2: CAPI (activa también los anuncios) ----
    var capiCk = el('input', { type: 'checkbox', id: 'astra-capi-acct' });
    capiCk.checked = !!d.capiReady;
    var capiSt = el('span', { class: 'astra-h' });
    var capiBox = el('div');
    if (d.capiReady) {
      confirmOnUncheck(capiCk, '/account/capi/off', 'Se dejará de avisar las ventas a Meta y se borrará la conexión (conjunto de datos y token). Para volver a activarla tendrás que pegar el token otra vez. Lo que ya está guardado en las conversaciones (monto, venta enviada) no se borra.', capiBox, capiSt);
    } else {
      applyOnCheck(capiCk, '/account/capi', capiSt);
    }

    var nodes = [
      el('h2', { text: META_TITLE }),
      el('label', { class: 'astra-ck' }, [adsCk, ADS_LABEL + ' ', adsSt]),
      el('div', { class: 'astra-h astra-ind', text: adsNote }),
      adsBox,
      list,
      el('label', { class: 'astra-ck', style: 'margin-top:14px' }, [capiCk, 'Activar API de conversiones (CAPI) ', capiSt]),
      el('div', { class: 'astra-h astra-ind', text: d.capiReady
        ? 'Activado. Se le avisa a Meta cuando un cliente de anuncio avanza o compra. El monto de la venta lo pone tu equipo antes de la etiqueta purchase.'
        : 'Le avisa a Meta qué clientes compraron, para que tus anuncios busquen más clientes como esos. Crea lo que haga falta: los atributos del anuncio (si aún no están) y Monto de la venta.' }),
      capiBox
    ];
    if (d.capiReady) metaSection(d).forEach(function (n) { nodes.push(n); });
    nodes.push(err);
    nodes.push(el('div', { class: 'astra-row' }, [close]));
    setBox(nodes, true);
  }

  // Conexión con Meta: datos del dataset y token (se guardan cifrados en el servidor).
  function metaSection(d) {
    var meta = d.meta || {};
    var out = [el('div', { class: 'astra-sub', text: 'Conexión con Meta' })];
    if (!meta.available) {
      out.push(el('div', { class: 'astra-h', text: 'El servidor todavía no tiene activada la conexión con Meta. Avisa a soporte.' }));
      return out;
    }
    var c = meta.config || {};
    var field = function (label, input, hint) {
      var nodes = [el('label', { class: 'astra-l', text: label }), input];
      if (hint) nodes.push(el('div', { class: 'astra-h', text: hint }));
      return nodes;
    };
    var ds = el('input', { type: 'text', value: c.datasetId || '', placeholder: 'Ej. 123456789012345', autocomplete: 'off', inputmode: 'numeric' });
    var waba = el('input', { type: 'text', value: c.wabaId || '', placeholder: 'Ej. 109876543210987', autocomplete: 'off', inputmode: 'numeric' });
    var tok = el('input', { type: 'password', value: '', autocomplete: 'new-password',
      placeholder: c.tokenHint ? 'Guardado (' + c.tokenHint + '). Déjalo vacío para conservarlo' : 'Token del usuario del sistema' });
    var cur = el('input', { type: 'text', value: c.currency || 'PEN', maxlength: '3', autocomplete: 'off', style: 'text-transform:uppercase' });
    var test = el('input', { type: 'text', value: c.testEventCode || '', placeholder: 'Ej. TEST12345 (vacío = ventas reales)', autocomplete: 'off' });
    var status = el('div', { class: 'astra-h' });
    if (c.datasetId) {
      status.textContent = '✅ Conectado' + (c.datasetName ? ' a "' + c.datasetName + '"' : '') + (c.testEventCode ? ' · en modo prueba' : '') + '.';
    } else {
      status.textContent = '⚠️ Falta conectar con Meta: todavía no se envía nada.';
    }
    var mErr = el('div', { class: 'astra-err', style: 'display:none' });
    var save = el('button', { class: 'astra-b astra-pri', type: 'button', text: c.datasetId ? 'Guardar conexión' : 'Conectar con Meta' });
    save.addEventListener('click', function () {
      var txt = save.textContent;
      save.disabled = true; save.textContent = 'Comprobando con Meta…'; mErr.style.display = 'none';
      modal.canEsc = false;
      api('POST', '/account/capi/meta', {
        accountId: modal.accountId, datasetId: ds.value, wabaId: waba.value, metaToken: tok.value,
        currency: cur.value, testEventCode: test.value
      }).then(function (r) {
        capiState.data = r;
        if (modal) { modal.canEsc = true; renderCapi(r); }
      }, function (e) {
        if (!modal) return;
        modal.canEsc = true;
        save.disabled = false; save.textContent = txt;
        mErr.textContent = e.message; mErr.style.display = '';
      });
    });
    out.push(el('div', { class: 'astra-h', text: 'Pon estas etiquetas en la conversación cuando pase cada cosa. Cada una se avisa a Meta una sola vez:' }));
    var evList = el('ul', { style: 'margin:6px 0;padding-left:20px;color:var(--a-mut)' });
    (d.events || []).forEach(function (e) {
      evList.appendChild(el('li', null, [el('code', { text: e.label }), ' → ' + e.event + '. ' + e.description]));
    });
    out.push(evList);
    out.push(el('div', { class: 'astra-h', text: 'Si tus ventas tardan más de una semana, usa también leadsubmitted y qualifiedlead: Meta aprende con lo que pasa en los primeros días. Lo avisado queda anotado en "Meta · Venta enviada"; para reenviar un evento, borra su línea y vuelve a poner la etiqueta.' }));
    out.push(status);
    [field('ID del conjunto de datos', ds, 'Administrador de eventos → tu conjunto de datos → Configuración.'),
      field('ID de la cuenta de WhatsApp Business', waba),
      field('Token de acceso', tok, 'De un usuario del sistema de tu portafolio comercial, con permiso sobre el conjunto de datos. Se guarda cifrado y no se vuelve a mostrar.'),
      field('Moneda', cur),
      field('Código de prueba (opcional)', test, 'Con un código, las ventas se ven en "Probar eventos" y no cuentan como reales. Bórralo para empezar a enviar ventas reales.')
    ].forEach(function (ns) { ns.forEach(function (n) { out.push(n); }); });
    out.push(mErr);
    out.push(el('div', { class: 'astra-row' }, [save]));
    return out;
  }

  // ---------------- editar mensajes (menú del mensaje en la conversación) ----------------
  // Chatwoot no deja editar un mensaje enviado. Se agrega "Editar" al menú del
  // mensaje (clic derecho o los tres puntos): edita el mensaje en WhatsApp (hasta
  // 15 min después de enviado) y AstraCalls deja una nota con el texto nuevo.
  var CONV_RE = /^\/app\/accounts\/(\d+)\/(?:[^?#]*\/)?conversations\/(\d+)/;
  var EDIT_ATTR = 'data-astra-edit';
  var editTarget = null; // { accountId, conversationId, messageId, text }
  var PENCIL_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="flex-shrink-0" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z"/></svg>';

  // Mensaje enviado por la cuenta (no nota privada, no entrante) y de texto.
  function editableMessage(target) {
    var c = target && target.closest && target.closest('[data-message-id]');
    if (!c || !c.classList.contains('justify-end')) return null;
    var m = location.pathname.match(CONV_RE);
    if (!m) return null;
    var b = c.querySelector('[data-bubble-name]');
    if (!b || b.getAttribute('data-bubble-name') !== 'text' || /\bbg-n-solid-amber\b/.test(b.className)) return null;
    var body = b.querySelector('.overflow-hidden') || b;
    return {
      accountId: Number(m[1]), conversationId: Number(m[2]),
      messageId: Number(c.getAttribute('data-message-id')),
      text: realMessageText(body.innerText || body.textContent || '')
    };
  }

  // Quita los encabezados que AstraCalls agrega en el CRM y que no son parte del
  // mensaje de WhatsApp: "📱 Enviado desde el celular" y, en grupos, "Nombre (tú):".
  function realMessageText(text) {
    var lines = String(text || '').replace(/\r/g, '').split('\n');
    if (lines.length > 1 && /^\s*(📱|Enviado desde el celular)/.test(lines[0])) lines.shift();
    if (lines.length > 1 && /\(tú\)\s*\*?\s*:\s*\*?\s*$/.test(lines[0])) lines.shift();
    return lines.join('\n').trim();
  }

  function rememberTarget(e) {
    try {
      if (e.target && e.target.closest && e.target.closest('.menu-container')) return; // clic dentro del menú
      editTarget = editableMessage(e.target);
    } catch (err) { editTarget = null; }
  }
  document.addEventListener('contextmenu', rememberTarget, true);
  document.addEventListener('pointerdown', rememberTarget, true);

  function closeChatwootMenu() {
    try { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); } catch (e) { /* noop */ }
    try { document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); document.body.click(); } catch (e) { /* noop */ }
  }

  function tryInjectEdit() {
    if (!editTarget) return;
    var menu = document.querySelector('.menu-container');
    if (!menu || menu.querySelector('[' + EDIT_ATTR + ']')) return;
    var items = menu.querySelectorAll(':scope > .menu');
    var copy = null;
    for (var i = 0; i < items.length; i++) {
      var lab = items[i].querySelector('.menu-label');
      if (lab && /^(Copiar|Copy|Copiar mensaje)$/i.test(lab.textContent.trim())) { copy = items[i]; break; }
    }
    if (!copy) return;
    var item = copy.cloneNode(true);
    item.setAttribute(EDIT_ATTR, '1');
    var svg = item.querySelector('svg');
    if (svg) svg.outerHTML = PENCIL_SVG;
    item.querySelector('.menu-label').textContent = 'Editar';
    var t = editTarget;
    item.addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      closeChatwootMenu();
      openEditModal(t);
    });
    copy.parentNode.insertBefore(item, copy.nextSibling);
  }

  function openEditModal(t) {
    if (modal || !t) return;
    ensureStyle();
    var ov = el('div', { class: 'astra-ov', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Editar mensaje' });
    var box = el('div', { class: 'astra-md' + (isDark() ? ' astra-dark' : '') });
    ov.appendChild(box);
    document.body.appendChild(ov);
    modal = { root: ov, box: box, accountId: t.accountId, stopped: false, timer: null };
    modal.onKey = function (e) { if (e.key === 'Escape' && modal && modal.canEsc) { e.stopPropagation(); closeModal(); } };
    document.addEventListener('keydown', modal.onKey, true);
    var owner = modal;
    var ta = el('textarea', { id: 'astra-edit-text', rows: '5', maxlength: '4096', style: 'width:100%!important;box-sizing:border-box!important;padding:8px 10px!important;border-radius:8px;border:1px solid var(--a-bd);background:var(--a-in);color:var(--a-fg);font:inherit;line-height:1.5!important;min-height:calc(7.5em + 16px)!important;max-height:60vh!important;resize:vertical!important' });
    ta.value = t.text;
    var err = el('div', { class: 'astra-err', style: 'display:none' });
    var save = el('button', { class: 'astra-b astra-pri', type: 'button', text: 'Guardar' });
    var cancel = el('button', { class: 'astra-b', type: 'button', text: 'Cancelar', onclick: closeModal });
    save.addEventListener('click', function () {
      var text = ta.value.trim();
      if (!text) { err.textContent = 'Escribe el texto nuevo.'; err.style.display = ''; return; }
      if (text === t.text) { closeModal(); return; }
      save.disabled = true; cancel.disabled = true; err.style.display = 'none';
      api('POST', '/message/edit', { accountId: t.accountId, conversationId: t.conversationId, messageId: t.messageId, text: text })
        .then(function () {
          if (modal !== owner) return;
          setBox([el('div', { class: 'astra-ok', text: '✅' }), el('p', { text: 'Mensaje editado en WhatsApp. En la conversación queda una nota con el texto nuevo.' })], true);
          owner.timer = setTimeout(function () { if (modal === owner) closeModal(); }, 2200);
        }, function (e) {
          if (modal !== owner) return;
          save.disabled = false; cancel.disabled = false;
          err.textContent = e.message; err.style.display = '';
        });
    });
    setBox([
      el('h2', { text: 'Editar mensaje' }),
      el('p', { text: 'Se cambia en el WhatsApp del contacto. Solo mensajes de texto, hasta 15 minutos después de enviarlos. En la conversación queda una nota con el texto nuevo.' }),
      ta, err,
      el('div', { class: 'astra-row' }, [cancel, save])
    ], true);
    ta.focus();
  }

  function tryInject() {
    try { tryInjectInbox(); } catch (e) { /* nunca romper la pantalla de Chatwoot */ }
    try { tryInjectCapi(); } catch (e) { /* nunca romper la pantalla de Chatwoot */ }
    try {
      var m = location.pathname.match(PATH_RE);
      if (!m) return;
      var grid = findGrid();
      if (!grid || grid.querySelector('[' + CARD_ATTR + ']')) return;
      var card = buildCard(grid, Number(m[1]));
      if (!card) return;
      ensureStyle();
      grid.appendChild(card);
    } catch (e) { /* nunca romper la pantalla de Chatwoot */ }
  }

  var scheduled = false;
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    var run = function () { scheduled = false; try { tryInject(); } catch (e) { /* noop */ } };
    (window.requestAnimationFrame || setTimeout)(run);
  }

  // Cambios de ruta en la SPA
  ['pushState', 'replaceState'].forEach(function (fn) {
    var orig = history[fn];
    if (typeof orig !== 'function') return;
    history[fn] = function () {
      var r = orig.apply(this, arguments);
      try { window.dispatchEvent(new Event('astra:route')); } catch (e) { /* noop */ }
      return r;
    };
  });
  window.addEventListener('astra:route', schedule);
  window.addEventListener('popstate', schedule);

  function boot() {
    try {
      new MutationObserver(function () {
        try { tryInjectEdit(); } catch (e) { /* nunca romper la pantalla de Chatwoot */ }
        try {
          var p = window.location.pathname;
          if (PATH_RE.test(p) || INBOX_RE.test(p) || CAPI_RE.test(p) || document.querySelector('[' + INBOX_ATTR + '],[' + CAPI_ATTR + ']')) schedule();
        } catch (e) { /* ventana cerrada */ }
      })
        .observe(document.body, { childList: true, subtree: true });
    } catch (e) { /* noop */ }
    schedule();
  }
  if (document.body) boot(); else document.addEventListener('DOMContentLoaded', boot);
})();
