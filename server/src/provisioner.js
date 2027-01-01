'use strict';

const { HttpError, normalizePhone, sanitizeInboxName, sha256, newId } = require('./util');
const { cleanCapiFields, SENT_ATTR, EVENTS } = require('./capi');

/** Días de historial permitidos en la UI: 7, 30 o 90 (por defecto 30). */
function clampDays(v) {
  const n = Number(v);
  return [7, 30, 90].includes(n) ? n : 30;
}

/** Motivo de CallFull para mostrar al cliente: texto corto, nunca una ruta ni un error HTTP. */
function clientReason(v) {
  return typeof v === 'string' && v.length <= 300 && !/\/api\/|https?\b/i.test(v) ? v.trim() : '';
}

function hostOf(u) {
  try { return new URL(String(u)).host.toLowerCase(); } catch { return ''; }
}

/** Lo escrito desde el celular: mensaje que abre la conversación, mensaje sin cambiar el estado, o nota privada. */
const DEVICE_MODES = ['open', 'keep', 'note'];
// cuando el cliente elimina un mensaje: conservar con nota (defecto) o eliminar
const CONTACT_DELETE = ['note', 'delete'];
// estado con que AstraCalls crea las conversaciones nuevas (pending = Captain atiende primero)
const CONV_STATUS = ['open', 'pending'];
// espejo archivar (WhatsApp) <-> resolver (Chatwoot): desactivado, resuelta o pendiente
const ARCHIVE_SYNC = ['off', 'resolved', 'pending'];
// Atributos de conversación con los datos del anuncio de Meta. Son de la CUENTA:
// se crean todos juntos (casilla al crear/conectar una bandeja, o desde la tarjeta
// "Anuncios de Meta" en Integraciones) y AstraCalls los llena en cualquier bandeja
// de la cuenta si existen. El asistente de IA los ve en cada conversación.
// No dependen de CAPI: CAPI solo se activa si ya existen.
const AD_ATTRIBUTES = [
  { key: 'ctwa_clid', name: 'Anuncio · Click ID', type: 'text', description: 'Click ID del anuncio de WhatsApp (ctwa_clid), para la API de conversiones de Meta' },
  { key: 'meta_ad_id', name: 'Anuncio · ID', type: 'text', description: 'ID del anuncio por el que llegó el contacto' },
  { key: 'anuncio_titulo', name: 'Anuncio · Título', type: 'text', description: 'Título del anuncio' },
  { key: 'anuncio_descripcion', name: 'Anuncio · Descripción', type: 'text', description: 'Texto del anuncio por el que llegó el contacto' },
  { key: 'anuncio_enlace', name: 'Anuncio · Enlace', type: 'link', description: 'Enlace del anuncio' },
  { key: 'anuncio_origen', name: 'Anuncio · Origen', type: 'text', description: 'Origen del anuncio (ej. FB_Ads)' },
];
// atributos propios de la API de conversiones (capi_enviado lo crea saveCapiMeta)
const CAPI_ATTRIBUTES = [
  { key: 'monto', name: 'Monto de la venta', type: 'number', description: 'Lo llena el equipo al cerrar la venta; es el valor que se le envía a Meta' },
];
// sin estos tres, CAPI no puede enviar nada
const CAPI_REQUIRED = ['ctwa_clid', 'meta_ad_id', 'monto'];
// etiquetas que avisan cada evento a Meta (se crean al activar CAPI; desactivar no las borra)
const CAPI_LABELS = EVENTS.map((e) => ({ title: e.label, description: e.description, color: e.color }));
const CAPI_FIRST_MSG = 'Primero activa la API de conversiones.';
const ADS_NEEDED_MSG = 'La API de conversiones necesita los anuncios activos.';
// marca que pone el provisioner cuando ya avisó la venta a Meta (evita reenviarla)
const SENT_ATTR_DEF = { key: SENT_ATTR, name: 'Meta · Venta enviada', type: 'text', description: 'Eventos avisados a Meta. Borra una línea y vuelve a poner la etiqueta para reenviar ese evento.' };
/** Agent Bot de la cuenta con el que AstraCalls publica lo escrito desde el celular. */
const DEVICE_BOT = { name: 'WhatsApp (celular)', description: 'Mensajes escritos desde el celular conectado a WhatsApp + Llamadas.' };
const DEVICE_TITLE = '📱 Enviado desde el celular';
// campos de la config de Chatwoot que son del ENLACE (o secretos / derivados): al recuperar, reconectar o mover
// de bandeja solo se cambian estos; todo lo demás (groups, channels, sign_msg...) se conserva tal como estaba
const LINK_FIELDS = ['url', 'account_id', 'account_token', 'inbox_id', 'inbox_identifier', 'device_bot_token', 'device_bot', 'delivery_failing', 'import_history', 'import_history_days'];

/** Número (solo dígitos) de una sesión de CallFull: el actual o el último conectado. */
function phoneOfSession(x) {
  return String((x && (x.jid || x.lastJid)) || '').split(/[:@]/)[0];
}

/** Mismo número aunque cambie el prefijo del país (ej. 52 y 521): coinciden los últimos 10 dígitos. */
function samePhone(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  return a.length >= 10 && b.length >= 10 && a.slice(-10) === b.slice(-10);
}

/** Sesión de CallFull vinculada y con conexión. */
function isConnected(s) {
  return !!s.paired && (s.state === 'open' || s.state === undefined);
}

const PROFILE_CACHE_MS = 15000;
const REPAIR_MIN_INTERVAL_MS = 20000;
const STUCK_CHECKS = 5;
const QR_GRACE_MS = 8000;

class Provisioner {
  /**
   * @param {object} deps { cfg, chatwoot, astracalls, log, now? }
   */
  constructor({ cfg, chatwoot, astracalls, log, now, capiStore, capiSender, evolution }) {
    this.cfg = cfg;
    this.evo = evolution && evolution.enabled ? evolution : null;
    this.capiStore = capiStore || null;
    this.capiSender = capiSender || null;
    this.cw = chatwoot;
    this.ac = astracalls;
    this.log = log;
    this.now = now || (() => Date.now());
    /** provisionId -> entrada de estado (en memoria, sin BD) */
    this.items = new Map();
    this.profileCache = new Map();
    this.accountHistory = new Map(); // accountId -> [timestamps] de aprovisionamientos
    this.recheckMs = 2000; // entre lecturas del estado antes de dar una sesión por atascada
    // sid -> número de la bandeja, tras escanear otro (CallFull ya guarda ese otro como lastJid)
    // shortcut: en memoria, se pierde al reiniciar el provisioner; persistirlo si llega a pasar
    this.expectedPhones = new Map();
    this._sweeper = null;
  }

  start() {
    this._sweeper = setInterval(() => this.sweep().catch(() => {}), 60000);
    if (this._sweeper.unref) this._sweeper.unref();
  }

  stop() {
    if (this._sweeper) clearInterval(this._sweeper);
  }

  // ---------- validación de usuario ----------

  async _profile(devise) {
    const key = sha256(devise['access-token'] + '|' + devise.client + '|' + devise.uid);
    const hit = this.profileCache.get(key);
    const t = this.now();
    if (hit && t - hit.at < PROFILE_CACHE_MS) return hit.profile;
    const profile = await this.cw.getProfile(devise);
    this.profileCache.set(key, { profile, at: t });
    return profile;
  }

  _requireAdmin(profile, accountId) {
    const acc = (profile.accounts || []).find((a) => Number(a.id) === Number(accountId));
    if (!acc || acc.role !== 'administrator') {
      throw new HttpError(403, 'Solo un administrador de esta cuenta puede conectar un número de WhatsApp.', 'forbidden');
    }
  }

  _requireMember(profile, accountId) {
    const acc = (profile.accounts || []).find((a) => Number(a.id) === Number(accountId));
    if (!acc) throw new HttpError(403, 'No perteneces a esta cuenta.', 'forbidden');
  }

  // ---------- editar mensajes ----------

  /**
   * Sesión de AstraCalls conectada a una bandeja (cuenta + bandeja + este
   * Chatwoot). Se arma con la lista de sesiones de AstraCalls y se guarda 1 min.
   */
  async _sidForInbox(acct, inbox) {
    const t = this.now();
    if (!this.sidByInbox || t - this.sidByInbox.at > 60000) {
      const map = new Map();
      const base = hostOf(this.cfg.chatwootUrl);
      const sessions = await this.ac.listSessions();
      await Promise.all(sessions.map(async (s) => {
        try {
          const c = await this.ac.getChatwootCfg(s.id);
          if (c && hostOf(c.url) === base && c.account_id && c.inbox_id) map.set(`${Number(c.account_id)}|${Number(c.inbox_id)}`, s.id);
        } catch { /* sesión sin Chatwoot */ }
      }));
      this.sidByInbox = { at: t, map };
    }
    return this.sidByInbox.map.get(`${acct}|${inbox}`) || null;
  }

  /**
   * Edita en WhatsApp un mensaje que el agente envió desde Chatwoot. Lo puede
   * usar cualquier agente de la cuenta con acceso a la conversación (Chatwoot lo
   * valida con su propio token). AstraCalls comprueba que el mensaje salió por
   * WhatsApp, es de texto y no pasaron 15 minutos, y deja una nota con el texto nuevo.
   */
  async editMessage(devise, { accountId, conversationId, messageId, text }) {
    const acct = Number(accountId), conv = Number(conversationId), msg = Number(messageId);
    if (![acct, conv, msg].every((n) => Number.isInteger(n) && n > 0)) throw new HttpError(400, 'Mensaje no válido.', 'bad_request');
    const body = typeof text === 'string' ? text.trim() : '';
    if (!body || body.length > 4096) throw new HttpError(400, 'Escribe el texto nuevo (máximo 4096 caracteres).', 'bad_request');
    const profile = await this._profile(devise);
    this._requireMember(profile, acct);
    const token = profile.access_token;
    if (!token) throw new HttpError(409, 'Tu usuario no tiene token de API disponible.', 'no_api_token');
    const c = await this.cw.getConversation(acct, token, conv);
    if (!c) throw new HttpError(404, 'No tienes acceso a esa conversación.', 'conversation_not_found');
    const sid = await this._sidForInbox(acct, Number(c.inbox_id));
    if (!sid) throw new HttpError(404, 'Esta conversación no es de WhatsApp + Llamadas.', 'not_managed');
    const r = await this.ac.editMessage(sid, msg, body, conv);
    if (r.status >= 200 && r.status < 300) {
      this.log.info('mensaje editado', { accountId: acct, conversationId: conv });
      return { edited: true };
    }
    const d = r.data || {};
    const status = r.status === 404 || r.status === 409 ? r.status : 502;
    throw new HttpError(status, d.message || 'No se pudo editar el mensaje en WhatsApp.', d.error || 'edit_failed');
  }

  // ---------- aprovisionar ----------

  /** Token del bot "WhatsApp (celular)" de la cuenta (lo crea si falta). Best-effort: null si no se pudo. */
  async _deviceBotToken(accountId, token) {
    try {
      return await this.cw.ensureAgentBot(accountId, token, DEVICE_BOT);
    } catch {
      return null;
    }
  }

  /** ¿La bandeja es de tipo API y su webhook ya apunta a este AstraCalls? */
  _isApiInbox(i) {
    return !!i && i.channel_type === 'Channel::Api';
  }

  /** Instancia de Evolution de la bandeja (por su webhook), o null. */
  _evoInstance(webhookUrl) {
    return this.evo ? this.evo.instanceFromWebhook(webhookUrl) : null;
  }

  _isAstraInbox(i) {
    return !!i && typeof i.webhook_url === 'string' && i.webhook_url.startsWith(this.ac.publicUrl);
  }

  /**
   * Bandejas de tipo API de la cuenta que todavía no están conectadas a este
   * AstraCalls (por ejemplo, una que usaba otro conector de WhatsApp). Se
   * pueden conectar conservando su historial, agentes y automatizaciones.
   */
  async availableInboxes(devise, accountId) {
    const { acct, token } = await this._adminToken(devise, accountId);
    if (!token) throw new HttpError(409, 'Tu usuario no tiene token de API disponible. Pide que se habilite "API y webhooks" en la cuenta.', 'no_api_token');
    const list = await this.cw.listInboxes(acct, token);
    const out = [];
    for (const i of list) {
      if (!this._isApiInbox(i)) continue;
      // webhook de AstraCalls pero sin sesión enlazada a esta bandeja (ej. un número conectado sin
      // configuración de Chatwoot): no está conectada de verdad y se puede volver a conectar
      const stale = this._isAstraInbox(i);
      if (stale && (await this._isManaged(acct, i))) continue;
      // otherProvider: la bandeja viene de Evolution; al conectar, esa instancia se apaga
      out.push({ id: Number(i.id), name: String(i.name || ''), otherProvider: !!this._evoInstance(i.webhook_url), ...(stale ? { hadNumber: true } : {}) });
    }
    return { inboxes: out };
  }

  /** ¿La bandeja tiene webhook de AstraCalls Y una sesión configurada para esta cuenta, bandeja y Chatwoot? */
  async _isManaged(acct, ib) {
    const prefix = this.ac.publicUrl + '/api/sessions/';
    const m = String(ib.webhook_url || '').slice(prefix.length).match(/^([A-Za-z0-9_-]{1,64})\/chatwoot\/webhook$/);
    if (!m) return false;
    let cfg = null;
    try { cfg = await this.ac.getChatwootCfg(m[1]); } catch { cfg = null; }
    return !!cfg && hostOf(cfg.url) === hostOf(this.cfg.chatwootUrl) && Number(cfg.account_id) === acct && Number(cfg.inbox_id) === Number(ib.id);
  }

  /** Sesiones de CallFull configuradas para enviar a esta bandeja (de esta cuenta y este Chatwoot). */
  async _sessionsPointingAt(acct, inboxId) {
    const base = hostOf(this.cfg.chatwootUrl);
    const out = [];
    const sessions = await this.ac.listSessions();
    await Promise.all(sessions.map(async (x) => {
      try {
        const c = await this.ac.getChatwootCfg(x.id);
        if (c && hostOf(c.url) === base && Number(c.account_id) === acct && Number(c.inbox_id) === Number(inboxId)) out.push(x.id);
      } catch { /* sesión sin Chatwoot */ }
    }));
    return out;
  }

  /**
   * Busca en CallFull el número que escribió el cliente, ANTES de emparejar. Devuelve null si no existe
   * (o ya se limpió), o { kind, ... } con lo más relevante:
   *  - same_account: tiene una bandeja activa en esta cuenta (inboxId, inboxName);
   *  - other_account: lo usa otra cuenta u otro Chatwoot (nunca se dice cuál);
   *  - recoverable: huérfana de esta cuenta, de esta cuenta sin bandeja, o sin Chatwoot y DESCONECTADA;
   *  - unowned_live: sin Chatwoot y conectada (puede ser de otro cliente): no se ofrece ni se desvincula antes del QR.
   * reuseInboxId: la bandeja que el cliente está reconectando; su propia sesión vieja se puede recuperar.
   */
  async _classifyNumber(acct, token, digits, reuseInboxId) {
    const sessions = (await this.ac.listSessions()).filter((x) => samePhone(phoneOfSession(x), digits));
    if (!sessions.length) return null;
    const orphans = await this.ac.listOrphans().catch(() => []);
    const base = String(this.cfg.chatwootUrl || '').replace(/\/+$/, '');
    const rank = { same_account: 4, other_account: 3, recoverable: 2, unowned_live: 1 };
    let best = null;
    for (const x of sessions) {
      const connected = !!x.paired && (x.state === 'open' || x.state === undefined);
      const recoverable = (purgeAt) => ({ kind: 'recoverable', sessionId: String(x.id), name: String(x.name || ''), phone: phoneOfSession(x), connected, protected: !!x.protected, purgeAt: purgeAt || null });
      let info;
      const orphan = orphans.find((o) => String(o.sessionId) === String(x.id) && Number(o.purgeAt) > this.now());
      if (orphan) {
        const mine = Number(orphan.accountId) === acct && String(orphan.chatwootUrl || '').replace(/\/+$/, '') === base;
        info = mine ? recoverable(Number(orphan.purgeAt)) : { kind: 'other_account' };
      } else {
        let cfg = null;
        try { cfg = await this.ac.getChatwootCfg(x.id); } catch { cfg = null; }
        if (!cfg || !cfg.url || !cfg.account_id || !cfg.inbox_id) {
          // sin Chatwoot: desconectada = se puede recuperar (emparejar no le quita nada a nadie); conectada = de
          // quién sea, no se ofrece ni se toca hasta que el QR pruebe que el teléfono es del cliente
          info = connected ? { kind: 'unowned_live', sessionId: String(x.id), connected: true, protected: !!x.protected } : recoverable(null);
        }
        else if (hostOf(cfg.url) === hostOf(this.cfg.chatwootUrl) && Number(cfg.account_id) === acct) {
          let ib = null;
          try { ib = await this.cw.getInbox(acct, token, Number(cfg.inbox_id)); } catch { ib = null; }
          if (ib && !(reuseInboxId && Number(cfg.inbox_id) === Number(reuseInboxId))) info = { kind: 'same_account', inboxId: Number(cfg.inbox_id), inboxName: String(ib.name || '') };
          else info = recoverable(null); // la bandeja ya no existe (la limpieza la va a marcar), o es la que se está reconectando
        } else info = { kind: 'other_account' };
      }
      if (!best || rank[info.kind] > rank[best.kind]) best = info;
    }
    return best;
  }

  /** Sesiones huérfanas de ESTA cuenta y ESTE Chatwoot (dentro del plazo que configura CallFull, 30 días por defecto). */
  async _orphansFor(acct) {
    const base = String(this.cfg.chatwootUrl || '').replace(/\/+$/, '');
    const list = await this.ac.listOrphans();
    return list.filter((o) => Number(o.accountId) === acct && String(o.chatwootUrl || '').replace(/\/+$/, '') === base);
  }

  /**
   * Números desvinculados de la cuenta que todavía se pueden recuperar: se borró
   * su bandeja y CallFull los guarda el plazo que configura (30 días por defecto). Recuperar = conectarlo a una bandeja
   * y escanear el QR con el mismo número; conserva su historial y configuración.
   */
  async recoverableNumbers(devise, accountId) {
    const acct = Number(accountId);
    if (!Number.isInteger(acct) || acct <= 0) throw new HttpError(400, 'Cuenta no válida.', 'bad_request');
    const profile = await this._profile(devise);
    this._requireAdmin(profile, acct);
    const list = await this._orphansFor(acct);
    return {
      numbers: list
        .filter((o) => Number(o.purgeAt) > this.now())
        .sort((a, b) => Number(a.purgeAt) - Number(b.purgeAt))
        .map((o) => ({ sessionId: String(o.sessionId), name: String(o.name || ''), phone: String(o.phone || ''), purgeAt: Number(o.purgeAt) })),
    };
  }

  async provision({ devise, accountId, inboxName, phone, record, method, importHistory, importHistoryDays, mirrorApi, groups, deviceMode, existingInboxId, recoverSessionId, asNew, metaAds }) {
    const histDays = clampDays(importHistoryDays);
    const acct = Number(accountId);
    if (!Number.isInteger(acct) || acct <= 0) throw new HttpError(400, 'Cuenta no válida.', 'bad_request');
    let existingId = null;
    if (existingInboxId !== undefined && existingInboxId !== null && existingInboxId !== '') {
      existingId = Number(existingInboxId);
      if (!Number.isInteger(existingId) || existingId <= 0) throw new HttpError(400, 'Bandeja no válida.', 'bad_request');
    }
    let recoverSid = null;
    if (recoverSessionId !== undefined && recoverSessionId !== null && recoverSessionId !== '') {
      recoverSid = String(recoverSessionId);
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(recoverSid)) throw new HttpError(400, 'Número a recuperar no válido.', 'bad_request');
    }
    let name = sanitizeInboxName(inboxName);
    if (!name && !existingId) throw new HttpError(400, 'Escribe un nombre para la bandeja.', 'bad_request');
    if (method !== 'qr' && method !== 'code') throw new HttpError(400, 'Método de emparejamiento no válido (usa "qr" o "code").', 'bad_request');
    let digits = null;
    if (phone !== undefined && phone !== null && String(phone).trim() !== '') {
      digits = normalizePhone(phone);
      if (!digits) throw new HttpError(400, 'El número no es válido: usa solo dígitos con código de país (ej. 5215512345678).', 'bad_request');
    }
    if (method === 'code' && !digits) throw new HttpError(400, 'Para el código de 8 caracteres necesitas indicar tu número con código de país.', 'bad_request');

    // 1) Validar usuario: administrador de la cuenta
    const profile = await this._profile(devise);
    this._requireAdmin(profile, acct);
    const token = profile.access_token;
    if (!token) {
      throw new HttpError(409, 'Tu usuario no tiene token de API disponible. Pide que se habilite "API y webhooks" en la cuenta.', 'no_api_token');
    }

    // cupo: lista de cuentas habilitadas
    if (this.cfg.allowedAccountIds && !this.cfg.allowedAccountIds.has(acct)) {
      throw new HttpError(403, 'Esta cuenta no tiene habilitado WhatsApp + Llamadas. Contacta a soporte.', 'account_not_allowed');
    }
    // ¿el número escrito ya existe en CallFull? (antes de crear nada)
    const found = digits ? await this._classifyNumber(acct, token, digits, existingId) : null;
    if (found && found.kind === 'same_account') {
      throw new HttpError(409, `Este número ya está conectado en la bandeja «${found.inboxName}».`, 'number_in_inbox', { inboxId: found.inboxId, inboxName: found.inboxName });
    }
    if (found && found.kind === 'other_account') {
      throw new HttpError(409, 'Este número ya está conectado en otra cuenta. Desconéctalo allí primero.', 'number_other_account');
    }
    if (found && found.kind === 'recoverable' && !recoverSid && !asNew) {
      throw new HttpError(409, 'Este número ya estuvo conectado y todavía se puede recuperar, con su historial. ¿Quieres recuperarlo?', 'number_exists',
        { sessionId: found.sessionId, phone: found.phone, connected: found.connected, ...(found.purgeAt ? { purgeAt: found.purgeAt } : {}) });
    }

    // cupo: bandejas API de AstraCalls ya existentes en la cuenta
    const existing = (await this.cw.listInboxes(acct, token)).filter((i) => this._isAstraInbox(i)).length;
    if (existing >= this.cfg.maxSessionsPerAccount) {
      throw new HttpError(409, 'Alcanzaste el límite de números de tu plan.', 'quota_reached');
    }

    // límite por cuenta por hora
    const t = this.now();
    const hist = (this.accountHistory.get(acct) || []).filter((x) => t - x < 3600000);
    if (hist.length >= this.cfg.provisionsPerAccountPerHour) {
      throw new HttpError(429, 'Se alcanzó el límite de intentos de esta cuenta. Inténtalo de nuevo más tarde.', 'rate_limited');
    }
    // bandeja existente: debe ser de esta cuenta, de tipo API y no estar ya conectada
    let reuse = null;
    if (existingId) {
      const ib = await this.cw.getInbox(acct, token, existingId);
      if (!ib) throw new HttpError(404, 'La bandeja no existe en esta cuenta.', 'inbox_not_found');
      if (!this._isApiInbox(ib)) throw new HttpError(400, 'Solo se pueden conectar bandejas de tipo API.', 'inbox_not_api');
      if (this._isAstraInbox(ib) && (await this._isManaged(acct, ib))) throw new HttpError(409, 'Esa bandeja ya está conectada a WhatsApp + Llamadas.', 'inbox_already_managed');
      reuse = {
        id: existingId,
        identifier: ib.inbox_identifier || ib.identifier || '',
        prevWebhook: typeof ib.webhook_url === 'string' ? ib.webhook_url : '',
        evoInstance: this._evoInstance(ib.webhook_url),
      };
      name = sanitizeInboxName(ib.name) || name || 'WhatsApp';
    }

    // número a recuperar: en espera de borrado de ESTA cuenta y ESTE Chatwoot, o sin bandeja y con el mismo número escrito
    let recover = null;
    if (recoverSid) {
      const orphan = (await this._orphansFor(acct)).find((o) => String(o.sessionId) === recoverSid && Number(o.purgeAt) > this.now()) || null;
      if (orphan) {
        const live = (await this.ac.listSessions().catch(() => [])).find((x) => x.id === recoverSid);
        recover = { ...orphan, connected: !!(live && live.paired && (live.state === 'open' || live.state === undefined)) };
      } else if (found && found.kind === 'recoverable' && found.sessionId === recoverSid) {
        recover = found;
      }
      if (!recover) throw new HttpError(404, 'Ese número ya no se puede recuperar (venció el plazo o ya se recuperó).', 'recover_not_found');
    }

    // sesiones que dejan de enviar a esta bandeja cuando el número nuevo se conecte:
    //  - las que ya estaban configuradas para ella (mover la bandeja a otro número);
    //  - la sesión vieja del mismo número si el cliente eligió "Conectar como nuevo" (salvo que esté protegida)
    const releases = new Map();
    if (reuse) {
      try {
        for (const sid of await this._sessionsPointingAt(acct, reuse.id)) if (!recover || sid !== recover.sessionId) releases.set(sid, { sid, logoutIfIdle: false });
      } catch { /* sin la lista: no se suelta nada */ }
    }
    if (found && (found.kind === 'recoverable' || found.kind === 'unowned_live') && !recover && !found.protected) {
      releases.set(found.sessionId, { sid: found.sessionId, logoutIfIdle: found.connected });
    }

    // opciones que ya tenía el número (recuperar: su propia sesión; mover bandeja: la sesión que la usaba)
    const keepFrom = recover ? recover.sessionId : (reuse && releases.size ? [...releases.keys()][0] : null);
    const kept = keepFrom ? await this._keptOptions(keepFrom) : null;

    hist.push(t);
    this.accountHistory.set(acct, hist);

    // recovered: la sesión ya existía; al revertir NO se borra (sigue en el plazo que configura CallFull (30 días por defecto))
    const created = { sid: null, inboxId: null, reuse, recovered: !!recover };
    let code = '';
    try {
      // 2) Sesión en AstraCalls (nueva, o la del número desvinculado que se recupera)
      created.sid = recover ? recover.sessionId : await this.ac.createSession(name);
      // 3) Bandeja API en Chatwoot con el webhook de esa sesión (o la existente, con el webhook cambiado)
      let inbox;
      if (reuse) {
        await this.cw.updateInboxWebhook(acct, token, reuse.id, this.ac.webhookUrlFor(created.sid));
        inbox = { id: reuse.id, identifier: reuse.identifier };
      } else {
        inbox = await this.cw.createApiInbox(acct, token, { name, webhookUrl: this.ac.webhookUrlFor(created.sid) });
      }
      created.inboxId = inbox.id;
      // 4) Configurar Chatwoot en AstraCalls (sin importar historial por defecto)
      const botToken = await this._deviceBotToken(acct, token);
      await this.ac.setChatwoot(created.sid, {
        url: this.cfg.chatwootUrl,
        account_id: acct,
        account_token: token,
        inbox_id: inbox.id,
        inbox_identifier: inbox.identifier,
        // el historial solo llega al vincular: hay que activarlo ANTES del emparejamiento
        // bandeja existente: su historial ya está en Chatwoot (importarlo lo duplicaría)
        import_history: !!importHistory && !reuse,
        import_history_days: histDays,
        ...(botToken ? { device_bot_token: botToken } : {}),
        // si el número ya tenía configuración se conserva tal cual; si no, valen los valores del formulario
        ...(kept || {
          groups: groups === true,
          mirror_api: !!mirrorApi,
          // fork de AstraCalls (rama lhcia): lo escrito desde el celular como mensaje
          // (publicado por el bot de la cuenta) y checks de entregado/leído. La imagen
          // oficial ignora estos campos.
          device_mode: DEVICE_MODES.includes(deviceMode) ? deviceMode : 'open',
          device_title: DEVICE_TITLE,
          read_receipts: true,
        }),
      });
      // 5) Grabación
      if (record) await this.ac.setRecording(created.sid, true);
      // 6) Emparejamiento. AstraCalls ya arranca el QR al crear la sesión; para "code" se pide el código.
      //    La sesión recuperada estaba desvinculada: hay que pedirle un QR nuevo.
      //    Si estaba conectada, primero se desvincula: escanear prueba que el teléfono es del cliente.
      if (recover && recover.connected) await this.ac.logout(created.sid);
      if (method === 'code') code = await this.ac.pairCode(created.sid, digits);
      else if (recover) await this.ac.pair(created.sid);
    } catch (e) {
      const rolled = await this._rollback(acct, token, created);
      const base = e instanceof HttpError ? e : new HttpError(500, 'Error inesperado al configurar la conexión.', 'internal');
      this.log.warn('provision falló; revertido', { accountId: acct, step: base.code, rolledBack: rolled });
      const suffix = rolled ? ' Se revirtieron los cambios.' : ' No se pudieron revertir todos los cambios; avisa al administrador del sistema.';
      throw new HttpError(base.status, base.message + suffix, base.code);
    }

    const id = newId();
    const created_at = this.now();
    this.items.set(id, {
      id, ownerUid: profile.id, accountId: acct, sid: created.sid, inboxId: created.inboxId, reuse, recovered: !!recover,
      releases: [...releases.values()].filter((r) => r.sid !== created.sid),
      method, code, record: !!record, phone: digits, token, createdAt: created_at,
      expiresAt: created_at + this.cfg.ttlMs, lastPair: created_at, connected: false, connectedPhone: '', cancelled: false,
    });
    // atributos del anuncio (opcional): si falla, la bandeja igual queda lista y se avisa al terminar
    if (metaAds === true) {
      const okAds = await this.ensureAdAttributes(acct, token);
      if (!okAds) {
        this.items.get(id).warning = 'La bandeja quedó lista, pero no se pudieron crear los atributos del anuncio. Puedes activarlos en Integraciones → Integración Meta Ads.';
        this.log.warn('provision: no se pudieron crear los atributos del anuncio', { provisionId: id, accountId: acct });
      }
    }
    this.log.info('provision creada', { provisionId: id, accountId: acct, inboxId: created.inboxId, method, existingInbox: !!reuse, recovered: !!recover });
    return { provisionId: id };
  }

  /**
   * Desvincula el número de una bandeja (botón "Desconectar"). La bandeja, las
   * conversaciones, las opciones y la sesión se conservan; para volver hay que
   * pasar por reconnect().
   */
  async disconnect(devise, { accountId, inboxId }) {
    const { sid, acct, inbox } = await this._resolveInbox(devise, accountId, inboxId);
    await this.ac.logout(sid);
    this.log.info('número desconectado', { accountId: acct, inboxId: inbox });
    return { connected: false };
  }

  /**
   * Reconecta el número de una bandeja ya existente (el celular lo quitó de sus
   * dispositivos vinculados). Reusa la sesión y la bandeja: solo pide un QR o un
   * código nuevo. Devuelve un id que se consulta con status() como cualquier conexión.
   * Si la sesión sigue vinculada y sin conexión tras unos segundos (atascada), primero se desvincula;
   * si ya está conectada no se toca y devuelve { connected: true }.
   * Con QR solo se acepta el número de la bandeja; con código se puede cambiar escribiendo el nuevo.
   */
  async reconnect(devise, { accountId, inboxId, method, phone }) {
    if (method !== 'qr' && method !== 'code') throw new HttpError(400, 'Método de emparejamiento no válido (usa "qr" o "code").', 'bad_request');
    let digits = null;
    if (phone !== undefined && phone !== null && String(phone).trim() !== '') {
      digits = normalizePhone(phone);
      if (!digits) throw new HttpError(400, 'El número no es válido: usa solo dígitos con código de país (ej. 5215512345678).', 'bad_request');
    }
    if (method === 'code' && !digits) throw new HttpError(400, 'Para el código de 8 caracteres necesitas indicar tu número con código de país.', 'bad_request');

    // administrador de la cuenta + la bandeja es de esta cuenta y de este Chatwoot (404 si no está enlazada)
    const { sid, acct, inbox } = await this._resolveInbox(devise, accountId, inboxId);
    const profile = await this._profile(devise);

    let code = '';
    let inboxPhone = '';
    try {
      // sin la lista no se sabe si está conectado: falla sin desvincular
      const read = async () => (await this.ac.listSessions()).find((x) => x.id === sid) || {};
      let session = await read();
      inboxPhone = this.expectedPhones.get(sid) || phoneOfSession(session);
      // al reiniciar CallFull o tras un corte, la sesión pasa unos segundos sin conexión y vuelve sola
      for (let i = 0; i < STUCK_CHECKS && session.paired && !isConnected(session); i++) {
        await new Promise((resolve) => setTimeout(resolve, this.recheckMs));
        session = await read();
      }
      if (isConnected(session)) return { connected: true };
      // CallFull no empareja una sesión que sigue vinculada ("session already paired")
      if (session.paired) {
        await this.ac.logout(sid);
        this.log.info('reconexión: sesión vinculada sin conexión, se desvincula', { accountId: acct, inboxId: inbox });
      }
      if (method === 'code') code = await this.ac.pairCode(sid, digits);
      else await this.ac.pair(sid);
    } catch (e) {
      this.log.warn('reconexión falló', { accountId: acct, inboxId: inbox, step: e instanceof HttpError ? e.code : 'internal' });
      if (e instanceof HttpError) throw e;
      throw new HttpError(502, 'No se pudo pedir el código de vinculación. Inténtalo de nuevo en unos segundos.', 'pair_failed');
    }

    const id = newId();
    const t = this.now();
    this.items.set(id, {
      id, ownerUid: profile.id, accountId: acct, sid, inboxId: inbox, reuse: null, recovered: false, reconnect: true,
      method, code, record: false, phone: method === 'code' ? digits : inboxPhone, inboxPhone, token: null, createdAt: t,
      expiresAt: t + this.cfg.ttlMs, lastPair: t, connected: false, connectedPhone: '', cancelled: false,
    });
    this.log.info('reconexión iniciada', { provisionId: id, accountId: acct, inboxId: inbox, method });
    return { provisionId: id };
  }

  /**
   * Opciones de la config de Chatwoot de una sesión, sin los campos de enlace; null si la sesión no tenía
   * configuración (entonces valen los valores del formulario). Si no se puede leer, se falla: es mejor no
   * conectar que dejar al cliente sin sus opciones.
   */
  async _keptOptions(sid) {
    let cfg;
    try { cfg = await this.ac.getChatwootCfg(sid); } catch { throw new HttpError(502, 'No se pudo leer la configuración actual del número. Intenta de nuevo.', 'chatwoot_error'); }
    if (!cfg || (!cfg.url && !cfg.inbox_id)) return null;
    const out = { ...cfg };
    for (const k of LINK_FIELDS) delete out[k];
    return out;
  }

  async _rollback(accountId, token, created) {
    let ok = true;
    if (created.inboxId && created.reuse) {
      // bandeja existente: nunca se borra; se le devuelve su webhook anterior
      try { await this.cw.updateInboxWebhook(accountId, token, created.inboxId, created.reuse.prevWebhook); } catch { ok = false; }
    } else if (created.inboxId) {
      try { if (!(await this.cw.deleteInbox(accountId, token, created.inboxId))) ok = false; } catch { ok = false; }
    }
    // sesión recuperada: no se borra; sigue desvinculada y en el plazo que configura CallFull (30 días por defecto)
    if (created.sid && !created.recovered) {
      try { await this.ac.deleteSession(created.sid); } catch { ok = false; }
    }
    return ok;
  }

  // ---------- bandejas ya conectadas (configuración y MCP) ----------

  /**
   * Resuelve la sesión de AstraCalls de una bandeja, verificando que:
   *  - el usuario es administrador de la cuenta,
   *  - el webhook de la bandeja apunta a una sesión de ESTE AstraCalls,
   *  - y esa sesión está configurada para ESA cuenta, ESA bandeja y ESTE Chatwoot
   *    (evita que alguien apunte su bandeja a la sesión de otro cliente).
   * Devuelve { sid } o lanza 404 si la bandeja no es de WhatsApp + Llamadas.
   */
  async _resolveInbox(devise, accountId, inboxId) {
    const acct = Number(accountId);
    const inbox = Number(inboxId);
    if (!Number.isInteger(acct) || acct <= 0 || !Number.isInteger(inbox) || inbox <= 0) {
      throw new HttpError(400, 'Cuenta o bandeja no válida.', 'bad_request');
    }
    const profile = await this._profile(devise);
    this._requireAdmin(profile, acct);
    const token = profile.access_token;
    if (!token) throw new HttpError(409, 'Tu usuario no tiene token de API disponible. Pide que se habilite "API y webhooks" en la cuenta.', 'no_api_token');

    const notManaged = () => new HttpError(404, 'Esta bandeja no está conectada a WhatsApp + Llamadas.', 'not_managed');
    const data = await this.cw.getInbox(acct, token, inbox);
    const webhook = data && typeof data.webhook_url === 'string' ? data.webhook_url : '';
    const prefix = this.ac.publicUrl + '/api/sessions/';
    if (!webhook.startsWith(prefix)) throw notManaged();
    const m = webhook.slice(prefix.length).match(/^([A-Za-z0-9_-]{1,64})\/chatwoot\/webhook$/);
    if (!m) throw notManaged();
    const sid = m[1];
    const cfg = await this.ac.getChatwootCfg(sid);
    const sameChatwoot = cfg && hostOf(cfg.url) === hostOf(this.cfg.chatwootUrl);
    if (!cfg || !sameChatwoot || Number(cfg.account_id) !== acct || Number(cfg.inbox_id) !== inbox) {
      this.log.warn('bandeja con webhook a una sesión que no le corresponde', { accountId: acct, inboxId: inbox });
      throw notManaged();
    }
    return { sid, cfg, acct, inbox, token };
  }

  /** Avance de las conversaciones que llegan al vincular. Solo pasa estado, cantidad y hora de fin. */
  async importStatus(devise, accountId, inboxId) {
    const { sid } = await this._resolveInbox(devise, accountId, inboxId);
    const d = (await this.ac.getImportStatus(sid)) || {};
    // CallFull manda RFC3339 (o null); al navegador va en milisegundos
    const finished = Date.parse(d.finishedAt);
    return {
      state: ['waiting', 'running', 'done', 'interrupted'].includes(d.state) ? d.state : 'none',
      conversations: Number.isInteger(d.conversations) && d.conversations > 0 ? d.conversations : 0,
      finishedAt: finished > 0 ? finished : null,
    };
  }

  /** Estado de la sincronización de etiquetas: solo los campos del contrato, ya validados. */
  async labelsSync(devise, accountId, inboxId) {
    const { sid } = await this._resolveInbox(devise, accountId, inboxId);
    const d = (await this.ac.getLabelsSync(sid)) || {};
    const int = (v) => (Number.isInteger(v) && v > 0 ? v : 0);
    // null = CallFull no lo mandó (no es lo mismo que 0)
    const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
    const finished = Date.parse(d.finishedAt);
    return {
      state: ['waiting_import', 'ready', 'running', 'done', 'failed', 'offline'].includes(d.state) ? d.state : 'none',
      stage: d.stage === 'contacts' ? 'contacts' : 'labels',
      labels: count(d.labels),
      done: int(d.done),
      total: int(d.total),
      existing: int(d.existing),
      created: int(d.created),
      conversationsLabeled: int(d.conversationsLabeled),
      withoutPhone: int(d.withoutPhone),
      updated: count(d.updated),
      failed: int(d.failed),
      finishedAt: finished > 0 ? finished : null,
      reason: clientReason(d.reason),
    };
  }

  async startLabelsSync(devise, accountId, inboxId) {
    const { sid, acct, inbox } = await this._resolveInbox(devise, accountId, inboxId);
    const r = await this.ac.startLabelsSync(sid);
    if (r.status === 200 || r.status === 202) {
      this.log.info('[labels] sincronización pedida', { accountId: acct, inboxId: inbox });
      return { started: true };
    }
    this.log.warn('[labels] CallFull rechazó la sincronización', { accountId: acct, inboxId: inbox, status: r.status });
    const reason = r.status === 409 || r.status === 429 ? clientReason(r.data && r.data.error) : '';
    if (reason) throw new HttpError(r.status, reason, 'labels_rejected');
    throw new HttpError(502, 'No se pudo iniciar la sincronización. Inténtalo de nuevo en unos minutos.', 'astracalls_error');
  }

  async inboxSettings(devise, accountId, inboxId) {
    const { sid, cfg, acct, token } = await this._resolveInbox(devise, accountId, inboxId);
    return this._settingsView(sid, await this._upgradeDevice(sid, cfg, acct, token));
  }

  /**
   * Bandejas conectadas antes del bot del celular: al abrir su configuración se les
   * prepara el bot y el título en español (una sola vez; si falla, se reintenta la
   * próxima vez que se abra).
   */
  async _upgradeDevice(sid, cfg, acct, token) {
    if (cfg.device_bot) return cfg;
    const botToken = await this._deviceBotToken(acct, token);
    if (!botToken) return cfg;
    try {
      await this.ac.setChatwoot(sid, { device_bot_token: botToken, device_title: DEVICE_TITLE });
    } catch {
      return cfg;
    }
    this.log.info('bot del celular preparado en bandeja existente', { accountId: acct });
    return (await this.ac.getChatwootCfg(sid)) || cfg;
  }

  async _settingsView(sid, cfg) {
    const [recording, sessions] = await Promise.all([
      this.ac.getRecording(sid),
      this.ac.listSessions().catch(() => []),
    ]);
    const s = sessions.find((x) => x.id === sid) || {};
    return {
      managed: true,
      connected: isConnected(s),
      phone: String(s.jid || s.lastJid || '').split(/[:@]/)[0] || '',
      recording,
      mirrorApi: !!cfg.mirror_api,
      groups: !!cfg.groups,
      // AstraCalls trae ambos encendidos por defecto (campo ausente = encendido)
      deviceMode: DEVICE_MODES.includes(cfg.device_mode) ? cfg.device_mode : 'open',
      deviceBot: !!cfg.device_bot,
      readReceipts: cfg.read_receipts !== false,
      contactDelete: CONTACT_DELETE.includes(cfg.contact_delete) ? cfg.contact_delete : 'note',
      conversationStatus: CONV_STATUS.includes(cfg.conversation_status) ? cfg.conversation_status : 'open',
      archiveSync: ARCHIVE_SYNC.includes(cfg.archive_sync) ? cfg.archive_sync : 'off',
      readMessages: !!cfg.read_messages,
      alwaysOnline: !!cfg.always_online,
      importHistory: !!cfg.import_history,
      importHistoryDays: clampDays(cfg.import_history_days),
      mcpEndpoint: this.ac.mcpEndpoint(),
      // CallFull no logra entregar a Chatwoot (token inválido, webhook ausente...): el cliente solo ve un aviso
      problem: !!cfg.delivery_failing,
    };
  }

  async updateInboxSettings(devise, { accountId, inboxId, recording, mirrorApi, groups, deviceMode, readReceipts, contactDelete, conversationStatus, archiveSync, readMessages, alwaysOnline, importHistory, importHistoryDays }) {
    const { sid } = await this._resolveInbox(devise, accountId, inboxId);
    if (deviceMode !== undefined && !DEVICE_MODES.includes(deviceMode)) {
      throw new HttpError(400, 'Opción no válida para lo escrito desde el celular.', 'bad_request');
    }
    if (contactDelete !== undefined && !CONTACT_DELETE.includes(contactDelete)) {
      throw new HttpError(400, 'Opción no válida para los mensajes eliminados.', 'bad_request');
    }
    if (conversationStatus !== undefined && !CONV_STATUS.includes(conversationStatus)) {
      throw new HttpError(400, 'Opción no válida para las conversaciones nuevas.', 'bad_request');
    }
    if (archiveSync !== undefined && !ARCHIVE_SYNC.includes(archiveSync)) {
      throw new HttpError(400, 'Opción no válida para archivar.', 'bad_request');
    }
    if (typeof recording === 'boolean') await this.ac.setRecording(sid, recording);
    const patch = {};
    if (typeof mirrorApi === 'boolean') patch.mirror_api = mirrorApi;
    if (typeof groups === 'boolean') patch.groups = groups;
    if (deviceMode !== undefined) patch.device_mode = deviceMode;
    if (typeof readReceipts === 'boolean') patch.read_receipts = readReceipts;
    if (contactDelete !== undefined) patch.contact_delete = contactDelete;
    if (conversationStatus !== undefined) patch.conversation_status = conversationStatus;
    if (archiveSync !== undefined) patch.archive_sync = archiveSync;
    if (typeof readMessages === 'boolean') patch.read_messages = readMessages;
    if (typeof alwaysOnline === 'boolean') patch.always_online = alwaysOnline;
    if (typeof importHistory === 'boolean') patch.import_history = importHistory;
    if (importHistoryDays !== undefined) patch.import_history_days = clampDays(importHistoryDays);
    // AstraCalls conserva lo que no viene en el payload (y el token si va vacío)
    if (Object.keys(patch).length) await this.ac.setChatwoot(sid, patch);
    this.log.info('configuración de bandeja actualizada', { accountId: Number(accountId), inboxId: Number(inboxId), fields: Object.keys(patch).concat(typeof recording === 'boolean' ? ['recording'] : []) });
    const cfg = await this.ac.getChatwootCfg(sid);
    return this._settingsView(sid, cfg || {});
  }

  // ---------- integración "Meta · API de conversiones" (cuenta) ----------

  async _adminToken(devise, accountId) {
    const acct = Number(accountId);
    if (!Number.isInteger(acct) || acct <= 0) throw new HttpError(400, 'Cuenta no válida.', 'bad_request');
    const profile = await this._profile(devise);
    this._requireAdmin(profile, acct);
    return { acct, token: profile.access_token };
  }

  /**
   * Crea en la cuenta los atributos del anuncio que falten. Idempotente: salta los que ya
   * existen y cuenta como éxito que otro camino los haya creado al mismo tiempo.
   * Nunca lanza: devuelve true si al final existen todos.
   */
  async ensureAdAttributes(acct, token) {
    try { return !!(await this.cw.ensureConversationAttributes(acct, token, AD_ATTRIBUTES)); } catch { return false; }
  }

  /** Crea las etiquetas de eventos de CAPI que falten. Nunca lanza: devuelve true si existen todas. */
  async ensureCapiLabels(acct, token) {
    try { return !!(await this.cw.ensureLabels(acct, token, CAPI_LABELS)); } catch { return false; }
  }

  /** Estado de la cuenta: anuncios de Meta (atributos) y API de conversiones, por separado. */
  async capiStatus(devise, accountId) {
    const { acct, token } = await this._adminToken(devise, accountId);
    let have = await this.cw.conversationAttributeKeys(acct, token);
    if (!have) throw new HttpError(502, 'No se pudo leer la configuración de Chatwoot. Intenta de nuevo.', 'chatwoot_error');
    // cuentas que activaron CAPI antes de que existieran todos los atributos del anuncio:
    // se completan los que faltan. Si falla, la vista se devuelve como está.
    if (CAPI_REQUIRED.every((k) => have.has(k)) && !AD_ATTRIBUTES.every((d) => have.has(d.key))) {
      await this.ensureAdAttributes(acct, token);
      try { have = (await this.cw.conversationAttributeKeys(acct, token)) || have; } catch { /* se queda la vista anterior */ }
    }
    // cuentas con CAPI activo de antes de las etiquetas: se crean las que falten (si falla, la vista sigue)
    if (CAPI_REQUIRED.every((k) => have.has(k))) await this.ensureCapiLabels(acct, token);
    return this._capiView(have, acct);
  }

  /**
   * Desactiva anuncios: borra las definiciones del anuncio (los valores ya guardados en las
   * conversaciones no se borran). Solo con CAPI apagado.
   */
  async disableAds(devise, accountId) {
    const { acct, token } = await this._adminToken(devise, accountId);
    const have = await this.cw.conversationAttributeKeys(acct, token);
    if (!have) throw new HttpError(502, 'No se pudo leer la configuración de Chatwoot. Intenta de nuevo.', 'chatwoot_error');
    if (CAPI_REQUIRED.every((k) => have.has(k))) throw new HttpError(409, ADS_NEEDED_MSG, 'capi_active');
    let ok = false;
    try { ok = await this.cw.deleteConversationAttributes(acct, token, AD_ATTRIBUTES.map((d) => d.key)); } catch { ok = false; }
    if (!ok) throw new HttpError(502, 'No se pudieron quitar los atributos del anuncio en Chatwoot. Intenta de nuevo.', 'chatwoot_error');
    this.log.info('atributos de anuncio borrados', { accountId: acct });
    return this._capiView(await this.cw.conversationAttributeKeys(acct, token) || new Set(), acct);
  }

  /**
   * Desactiva CAPI: borra la conexión con Meta, el webhook de la cuenta y las definiciones
   * `monto` y `capi_enviado`. Los atributos del anuncio no se tocan. Repetirlo termina el trabajo.
   */
  async disableCapi(devise, accountId, publicBase) {
    const { acct, token } = await this._adminToken(devise, accountId);
    const base = this.cfg.publicUrl || publicBase;
    if (!base) throw new HttpError(503, 'Falta la dirección pública del servidor (PUBLIC_URL). Avisa a soporte.', 'capi_unavailable');
    const fail = (what) => new HttpError(502, `No se pudo desactivar la API de conversiones (${what}). Intenta de nuevo.`, 'chatwoot_error');
    try { if (this.capiStore) this.capiStore.delete(acct); } catch { throw fail('conexión con Meta'); }
    let hooks = false;
    try { hooks = await this.cw.deleteAccountWebhooks(acct, token, `${base}/capi/hook/${acct}/`); } catch { hooks = false; }
    if (!hooks) throw fail('webhook');
    let attrs = false;
    try { attrs = await this.cw.deleteConversationAttributes(acct, token, [...CAPI_ATTRIBUTES.map((d) => d.key), SENT_ATTR]); } catch { attrs = false; }
    if (!attrs) throw fail('atributos');
    this.log.info('CAPI desactivada', { accountId: acct });
    return this._capiView(await this.cw.conversationAttributeKeys(acct, token) || new Set(AD_ATTRIBUTES.map((d) => d.key)), acct);
  }

  /** Anuncios de Meta: crea los atributos del anuncio que falten (sin tocar CAPI). */
  async enableAds(devise, accountId) {
    const { acct, token } = await this._adminToken(devise, accountId);
    if (!(await this.ensureAdAttributes(acct, token))) throw new HttpError(502, 'No se pudieron crear los atributos del anuncio en Chatwoot. Intenta de nuevo.', 'chatwoot_error');
    this.log.info('atributos de anuncio creados', { accountId: acct });
    return this._capiView(await this.cw.conversationAttributeKeys(acct, token) || new Set(AD_ATTRIBUTES.map((d) => d.key)), acct);
  }

  /** API de conversiones: crea "monto" y, si faltan, los atributos del anuncio. */
  async enableCapi(devise, accountId) {
    const { acct, token } = await this._adminToken(devise, accountId);
    let ok = false;
    try { ok = await this.cw.ensureConversationAttributes(acct, token, [...AD_ATTRIBUTES, ...CAPI_ATTRIBUTES]); } catch { ok = false; }
    if (!ok) throw new HttpError(502, 'No se pudieron crear los atributos en Chatwoot. Intenta de nuevo.', 'chatwoot_error');
    if (!(await this.ensureCapiLabels(acct, token))) throw new HttpError(502, 'No se pudieron crear las etiquetas en Chatwoot. Intenta de nuevo.', 'chatwoot_error');
    this.log.info('atributos de CAPI creados', { accountId: acct });
    return this._capiView(await this.cw.conversationAttributeKeys(acct, token) || new Set([...AD_ATTRIBUTES, ...CAPI_ATTRIBUTES].map((d) => d.key)), acct);
  }

  _capiView(have, accountId) {
    const attributes = [...AD_ATTRIBUTES, ...CAPI_ATTRIBUTES].map((d) => ({ key: d.key, name: d.name, present: have.has(d.key) }));
    const store = this.capiStore;
    return {
      // anuncios de Meta: todos los atributos del anuncio existen
      ads: AD_ATTRIBUTES.every((d) => have.has(d.key)),
      // CAPI: existen los atributos requeridos (puede estarlo en cuentas viejas sin los demás del anuncio)
      capiReady: CAPI_REQUIRED.every((k) => have.has(k)),
      attributes,
      // etiquetas que el equipo pone en la conversación para avisar cada evento a Meta
      events: EVENTS.map((e) => ({ label: e.label, event: e.event, description: e.description })),
      meta: {
        available: !!(store && store.ready),
        config: store && accountId ? store.view(accountId) : null,
      },
    };
  }

  /**
   * Guarda la conexión con Meta de la cuenta: valida el token contra el dataset,
   * lo guarda cifrado, crea el atributo capi_enviado y el webhook de la cuenta
   * que avisa al provisioner cuando cambia una conversación.
   */
  async saveCapiMeta(devise, accountId, body, publicBase) {
    const { acct, token } = await this._adminToken(devise, accountId);
    const store = this.capiStore;
    if (!store || !store.ready || !this.capiSender) throw new HttpError(503, 'Falta configurar el servidor (CAPI_SECRET). Avisa a soporte.', 'capi_unavailable');
    const base = this.cfg.publicUrl || publicBase;
    if (!base) throw new HttpError(503, 'Falta la dirección pública del servidor (PUBLIC_URL). Avisa a soporte.', 'capi_unavailable');
    const haveKeys = await this.cw.conversationAttributeKeys(acct, token);
    if (!haveKeys) throw new HttpError(502, 'No se pudo leer la configuración de Chatwoot. Intenta de nuevo.', 'chatwoot_error');
    if (!CAPI_REQUIRED.every((k) => haveKeys.has(k))) throw new HttpError(409, CAPI_FIRST_MSG, 'capi_required');
    const prev = store.get(acct);
    const { fields, error } = cleanCapiFields(body || {}, { hasToken: !!(prev && prev.metaToken) });
    if (error) throw new HttpError(400, error, 'bad_request');
    const metaToken = fields.metaToken || prev.metaToken;
    let datasetName = '';
    try { datasetName = await this.capiSender.verifyDataset(fields.datasetId, metaToken); } catch (e) { throw new HttpError(400, e.message, 'meta_rejected'); }
    let ok = false;
    try { ok = await this.cw.ensureConversationAttributes(acct, token, [SENT_ATTR_DEF]); } catch { ok = false; }
    if (!ok) throw new HttpError(502, 'No se pudo crear el atributo "Meta · Venta enviada" en Chatwoot. Intenta de nuevo.', 'chatwoot_error');
    const rec = store.set(acct, { ...fields, datasetName, cwToken: token });
    const prefix = `${base}/capi/hook/${acct}/`;
    let hook = false;
    try {
      hook = await this.cw.ensureAccountWebhook(acct, token, { url: prefix + rec.hookSecret, prefix, subscriptions: ['conversation_updated'] });
    } catch { hook = false; }
    if (!hook) throw new HttpError(502, 'Se guardaron los datos, pero no se pudo crear el webhook en Chatwoot. Intenta de nuevo.', 'chatwoot_error');
    this.log.info('conexión con Meta guardada', { accountId: acct, test: !!fields.testEventCode });
    const have = await this.cw.conversationAttributeKeys(acct, token) || new Set();
    return this._capiView(have, acct);
  }

  async listMcpKeys(devise, accountId, inboxId) {
    const { sid } = await this._resolveInbox(devise, accountId, inboxId);
    const { keys } = await this.ac.listMcpKeys(sid);
    return {
      endpoint: this.ac.mcpEndpoint(),
      max: this.cfg.mcpKeysPerInbox,
      keys: keys.map((k) => ({ id: k.id, name: k.name, prefix: k.prefix, readOnly: !!k.readOnly, createdAt: k.createdAt, lastUsedAt: k.lastUsedAt || null })),
    };
  }

  async createMcpKey(devise, { accountId, inboxId, name, readOnly }) {
    const { sid } = await this._resolveInbox(devise, accountId, inboxId);
    // cupo de llaves por bandeja (por defecto 1). El cliente no puede revocar desde
    // Chatwoot: si la pierde, el administrador la revoca en el panel de AstraCalls.
    const { keys } = await this.ac.listMcpKeys(sid);
    if (keys.length >= this.cfg.mcpKeysPerInbox) {
      throw new HttpError(409, 'Esta bandeja ya tiene su llave de IA. Si la perdiste o crees que se filtró, contacta a soporte para revocarla.', 'mcp_key_limit');
    }
    const clean = sanitizeInboxName(name) || 'Mi IA';
    const r = await this.ac.createMcpKey(sid, clean, !!readOnly);
    const endpoint = this.ac.mcpEndpoint();
    this.log.info('llave MCP creada', { accountId: Number(accountId), inboxId: Number(inboxId), readOnly: !!readOnly });
    return {
      key: { id: r.key && r.key.id, name: clean, prefix: r.key && r.key.prefix, readOnly: !!readOnly },
      secret: r.secret, // se muestra una sola vez; nunca se registra
      endpoint,
      url: `${endpoint}/${r.secret}`,
    };
  }

  // ---------- estado ----------

  async _authorized(id, devise) {
    const item = this.items.get(id);
    if (!item) throw new HttpError(404, 'La solicitud no existe o ya expiró.', 'not_found');
    const profile = await this._profile(devise);
    if (profile.id !== item.ownerUid) throw new HttpError(404, 'La solicitud no existe o ya expiró.', 'not_found');
    this._requireAdmin(profile, item.accountId);
    return item;
  }

  async status(id, devise) {
    const item = await this._authorized(id, devise);
    const base = { inboxId: item.inboxId, accountId: item.accountId, ...(item.warning ? { warning: item.warning } : {}) };
    // al reconectar con QR no se escribió ningún número: la pantalla muestra el de la bandeja
    const expected = item.reconnect && item.method === 'qr' ? { expectedPhone: item.phone } : {};
    if (item.cancelled) return item.mismatch ? { state: 'mismatch', scannedPhone: item.mismatch, ...expected, ...base } : { state: 'cancelled', ...base };
    if (this.now() > item.expiresAt && !item.connected) return { state: 'expired', ...base };
    if (item.connected) return { state: 'connected', connectedPhone: item.connectedPhone, ...base };

    const auth = await this.ac.getAuth(item.sid);
    if (auth.paired && (auth.state === 'open' || auth.state === undefined)) {
      const scanned = String(auth.jid || '').split(/[:@]/)[0] || '';
      // el teléfono que se vinculó no es el esperado (el escrito, o el de la bandeja): se desvincula y se revierte todo
      if (item.phone && scanned && !samePhone(item.phone, scanned)) {
        item.mismatch = scanned;
        if (item.inboxPhone) this.expectedPhones.set(item.sid, item.inboxPhone);
        try { await this.ac.logout(item.sid); } catch { /* se revierte igual */ }
        await this._discard(item);
        this.log.warn('provision revertida: el número escaneado no coincide', { provisionId: id, accountId: item.accountId });
        return { state: 'mismatch', scannedPhone: scanned, ...expected, ...base };
      }
      item.connected = true;
      item.connectedPhone = scanned;
      this.expectedPhones.delete(item.sid);
      item.token = null; // ya no se necesita para revertir
      this.log.info('provision conectada', { provisionId: id, accountId: item.accountId });
      if (item.reuse && item.reuse.evoInstance) this._shutdownEvolution(item);
      await this._releaseOld(item);
      return { state: 'connected', connectedPhone: item.connectedPhone, ...base };
    }

    if (item.method === 'code') {
      const code = (auth.code && auth.state === 'pairing_code') ? auth.code : item.code;
      return { state: 'code', code, ...base };
    }

    // QR: si aún no hay o el QR caducó (logged_out), pedir uno nuevo con límite de frecuencia
    const t = this.now();
    const stale = !auth.qr && (auth.state === 'logged_out' || t - item.createdAt > QR_GRACE_MS);
    if (stale && t - item.lastPair > REPAIR_MIN_INTERVAL_MS) {
      item.lastPair = t;
      try { await this.ac.pair(item.sid); } catch { /* se reintenta luego */ }
    }
    if (auth.qr) return { state: 'qr', qr: auth.qr, ...base };
    return { state: 'starting', ...base };
  }

  /**
   * El número nuevo ya quedó vinculado: las sesiones viejas que enviaban a la misma bandeja se
   * desenlazan en CallFull (pasan a limpieza y se pueden recuperar mientras dure el plazo).
   * Nunca deben quedar dos sesiones enviando a la misma bandeja. Best-effort: si falla, se registra.
   */
  async _releaseOld(item) {
    const list = item.releases || [];
    item.releases = [];
    for (const r of list) {
      try {
        const mode = await this.ac.releaseChatwoot(r.sid);
        // sin Chatwoot no hay limpieza: si seguía vinculada con el mismo número, se desvincula para que no duplique
        if (mode === 'none' && r.logoutIfIdle) await this.ac.logout(r.sid);
        this.log.info('sesión vieja soltada de la bandeja', { accountId: item.accountId, inboxId: item.inboxId, released: mode });
      } catch (e) {
        this.log.warn('no se pudo soltar la sesión vieja; revisa CallFull', { accountId: item.accountId, inboxId: item.inboxId, step: e instanceof HttpError ? e.code : 'internal' });
      }
    }
  }

  /**
   * La bandeja venía de Evolution y el número ya quedó vinculado en AstraCalls:
   * se cierra la sesión de esa instancia en Evolution (no se borra) para que los
   * mensajes no entren dos veces. Solo después de conectar: si el QR falla o se
   * cancela, Evolution sigue funcionando.
   */
  _shutdownEvolution(item) {
    const instance = item.reuse.evoInstance;
    item.reuse.evoInstance = null; // una sola vez
    this.evo.logout(instance).then((ok) => {
      if (ok) this.log.info('instancia de Evolution apagada', { accountId: item.accountId, inboxId: item.inboxId });
      else this.log.warn('no se pudo apagar la instancia de Evolution; apágala a mano', { accountId: item.accountId, inboxId: item.inboxId });
    });
  }

  /** Cancela y revierte si todavía no está conectada. */
  async cancel(id, devise) {
    const item = await this._authorized(id, devise);
    if (item.connected) return { state: 'connected', inboxId: item.inboxId, accountId: item.accountId };
    await this._discard(item);
    return { state: 'cancelled', inboxId: item.inboxId, accountId: item.accountId };
  }

  async _discard(item) {
    item.cancelled = true;
    if (item.reconnect) return; // bandeja y sesión ya existían: nada que revertir
    const token = item.token;
    item.token = null;
    const rolled = await this._rollback(item.accountId, token, { sid: item.sid, inboxId: item.inboxId, reuse: item.reuse, recovered: item.recovered });
    this.log.info('provision descartada', { provisionId: item.id, accountId: item.accountId, rolledBack: rolled });
  }

  /** Expira (>15 min) y limpia; revierte lo no conectado. */
  async sweep() {
    const t = this.now();
    for (const [id, item] of [...this.items]) {
      if (t <= item.expiresAt + 60000) continue;
      if (!item.connected && !item.cancelled) await this._discard(item);
      this.items.delete(id);
    }
    for (const [k, v] of [...this.profileCache]) if (t - v.at > PROFILE_CACHE_MS) this.profileCache.delete(k);
    for (const [k, v] of [...this.accountHistory]) {
      const f = v.filter((x) => t - x < 3600000);
      if (f.length) this.accountHistory.set(k, f); else this.accountHistory.delete(k);
    }
  }
}

module.exports = { Provisioner };
