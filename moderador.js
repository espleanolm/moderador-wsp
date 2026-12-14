const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, delay, Browsers } = require('@whiskeysockets/baileys');
const P = require('pino');
const fs = require('fs');
const path = require('path');
const http = require('http');

const NUMERO_DUENO = '5492646795440';
const ARCHIVO_DATOS = path.join(__dirname, 'data.json');
const CARPETA_AUTH = 'auth';
const LOGGER = P({ level: 'silent' });
const PORT = process.env.PORT || 3000;

let sock = null;
let reconectando = false;
let codigoActual = null;
let codigoGeneradoEn = 0;
let generandoCodigo = false;

let datos = { grupos: {}, suspendidos: {}, antiFlood: {}, antiSpam: {}, metadataCache: {} };

// ==================== SERVIDOR HTTP (mantiene Render despierto) ====================
http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');

  // Ruta para generar código nuevo
  if (req.url === '/codigo') {
    if (!sock) {
      res.writeHead(503, { 'Content-Type': 'text/plain' });
      return res.end('Bot no inicializado todavía. Esperá 10 segundos y recargá.');
    }
    if (sock.authState.creds.registered) {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end('✅ Ya estás vinculado. No necesitás código.');
    }
    if (generandoCodigo) {
      res.writeHead(429, { 'Content-Type': 'text/plain' });
      return res.end('⏳ Generando código... esperá 5 segundos y recargá.');
    }
    generandoCodigo = true;
    try {
      const codigo = await sock.requestPairingCode(NUMERO_DUENO);
      codigoActual = codigo;
      codigoGeneradoEn = Date.now();
      const segundos = 60;
      console.log('==========================================');
      console.log(`📱 CODIGO DE VINCULACION: ${codigo}`);
      console.log(`⏱️ Válido por ${segundos} segundos (hasta ${new Date(codigoGeneradoEn + segundos*1000).toLocaleTimeString()})`);
      console.log('==========================================');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<html><body style="font-family:sans-serif;text-align:center;padding:40px">
        <h1>📱 Código de vinculación</h1>
        <h2 style="font-size:48px;letter-spacing:8px;color:#25D366">${codigo}</h2>
        <p>⏱️ Tenés <b>60 segundos</b> para ingresarlo en WhatsApp</p>
        <p>WhatsApp → Dispositivos vinculados → Vincular con número de teléfono</p>
        <p style="color:#999;font-size:12px">Generado a las ${new Date(codigoGeneradoEn).toLocaleTimeString()}</p>
      </body></html>`);
    } catch (e) {
      console.error('❌ Error generando código:', e.message);
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      return res.end('❌ Error: ' + e.message + '\n\nEsperá 10 segundos y recargá /codigo.');
    } finally {
      generandoCodigo = false;
    }
    return;
  }

  // Ruta de ping (para UptimeRobot o similar)
  if (req.url === '/ping') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end('pong');
  }

  // Ruta de estado
  if (req.url === '/estado') {
    const vinculado = sock?.authState?.creds?.registered || false;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(`<html><body style="font-family:sans-serif;padding:40px">
      <h1>Estado del bot</h1>
      <p>Vinculado: <b>${vinculado ? '✅ SÍ' : '❌ NO'}</b></p>
      ${!vinculado ? '<p><a href="/codigo" style="font-size:24px">👉 Generar código de vinculación</a></p>' : ''}
      <p>Último código: ${codigoActual || 'ninguno'}</p>
      ${codigoActual ? `<p>Generado: ${new Date(codigoGeneradoEn).toLocaleTimeString()}</p>` : ''}
    </body></html>`);
  }

  // Raíz
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<html><body style="font-family:sans-serif;padding:40px">
    <h1>🤖 Moderador WSP activo</h1>
    <p><a href="/estado">Ver estado</a></p>
    <p><a href="/codigo">Generar código de vinculación</a></p>
  </body></html>`);
}).listen(PORT, () => console.log(`🌐 HTTP escuchando en puerto ${PORT}`));

// ==================== PERSISTENCIA ====================
function cargarDatos() {
  try {
    if (fs.existsSync(ARCHIVO_DATOS)) {
      datos = JSON.parse(fs.readFileSync(ARCHIVO_DATOS, 'utf-8'));
      datos.grupos = datos.grupos || {};
      datos.suspendidos = datos.suspendidos || {};
      datos.antiFlood = datos.antiFlood || {};
      datos.antiSpam = datos.antiSpam || {};
      datos.metadataCache = datos.metadataCache || {};
    }
  } catch (e) {
    datos = { grupos: {}, suspendidos: {}, antiFlood: {}, antiSpam: {}, metadataCache: {} };
  }
}
function guardarDatos() {
  try { fs.writeFileSync(ARCHIVO_DATOS, JSON.stringify(datos, null, 2), 'utf-8'); } catch (e) {}
}
setInterval(guardarDatos, 30000);

// ==================== UTILIDADES ====================
function obtenerJidReal(participant, participantAlt) {
  if (participantAlt && participantAlt.includes('@s.whatsapp.net')) return participantAlt;
  if (participant && participant.includes('@lid')) return participantAlt || participant;
  return participant;
}
function numeroDeJid(jid) { return jid ? jid.split('@')[0] : ''; }
function esDueno(jid) { return numeroDeJid(jid) === NUMERO_DUENO; }
function configGrupo(grupoId) {
  if (!datos.grupos[grupoId]) datos.grupos[grupoId] = { palabras: [], linksActivo: false };
  return datos.grupos[grupoId];
}
async function metadataGrupo(grupoId) {
  const ahora = Date.now();
  if (datos.metadataCache[grupoId] && (ahora - datos.metadataCache[grupoId].timestamp < 300000)) return datos.metadataCache[grupoId].metadata;
  try {
    const metadata = await sock.groupMetadata(grupoId);
    datos.metadataCache[grupoId] = { metadata, timestamp: ahora };
    return metadata;
  } catch (e) { return null; }
}
async function botEsAdmin(grupoId) {
  const metadata = await metadataGrupo(grupoId);
  if (!metadata) return false;
  const botJid = sock.user.id;
  const p = metadata.participants.find(x => x.id === botJid);
  return p && (p.admin === 'admin' || p.admin === 'superadmin');
}
async function borrarMensaje(grupoId, msgKey, motivo) {
  try {
    if (!(await botEsAdmin(grupoId))) return false;
    await sock.sendMessage(grupoId, { delete: msgKey });
    if (motivo) await sock.sendMessage(grupoId, { text: motivo });
    return true;
  } catch (e) { return false; }
}
async function enviarGrupo(grupoId, texto, mentions = []) {
  try { await sock.sendMessage(grupoId, { text: texto, mentions }); } catch (e) {}
}

// ==================== TEXTOS ====================
const REGLAS_GRUPO = `📋 *REGLAS DEL GRUPO*\n1. No spam.\n2. No links sin permiso.\n3. No palabras prohibidas.\n4. Respeto entre miembros.\n5. Cualquier infracción será sancionada.`;

const AYUDA_CORTA = `🤖 *COMANDOS DISPONIBLES*\n.dam - Estado del bot\n.reg - Reglas del grupo\n.ayu - Esta ayuda\n.inf @usuario - Info del usuario\n.cie - Cerrar grupo (solo dueño)\n.abr - Abrir grupo (solo dueño)\n.pin - Fijar mensaje (responder)\n.bor - Borrar mensaje (responder, solo dueño)\n\n*Moderación (solo dueño)*\n+pal "palabra" - Agregar palabra prohibida\n-pal "palabra" - Quitar palabra prohibida\n+lin - Activar filtro de links\n-lin - Desactivar filtro de links\n.sus @usuario 1 - Suspender X días\n.qui @usuario - Quitar suspensión`;

// ==================== COMANDOS ====================
async function manejarComando(msg, grupoId, texto) {
  const remitente = msg.key.participant;
  const esDueño = esDueno(obtenerJidReal(remitente, msg.key.participantAlt));

  if (texto === '.dam') {
    const cfg = configGrupo(grupoId);
    const susp = Object.keys(datos.suspendidos[grupoId] || {});
    const lista = susp.length ? susp.map(j => `@${numeroDeJid(j)}`).join(', ') : 'Ninguno';
    await enviarGrupo(grupoId, `📊 *ESTADO DEL BOT*\nPalabras: ${cfg.palabras.length ? cfg.palabras.join(', ') : 'Ninguna'}\nLinks: ${cfg.linksActivo ? '✅ Activado' : '❌ Desactivado'}\nSuspendidos (${susp.length}): ${lista}\nComandos: .dam .reg .ayu .inf .cie .abr .pin .bor +pal -pal +lin -lin .sus .qui`);
    return true;
  }
  if (texto === '.reg') { await enviarGrupo(grupoId, REGLAS_GRUPO); return true; }
  if (texto === '.ayu') { await enviarGrupo(grupoId, AYUDA_CORTA); return true; }

  if (texto.startsWith('.inf ')) {
    const m = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
    if (!m) { await enviarGrupo(grupoId, '❌ Debes mencionar a un usuario.'); return true; }
    const jidReal = obtenerJidReal(m, null);
    const s = datos.suspendidos[grupoId]?.[jidReal];
    const suspendido = s && s.hasta > Date.now();
    await enviarGrupo(grupoId, `👤 *INFO*\nNúmero: +${numeroDeJid(jidReal)}\nSuspendido: ${suspendido ? `Sí (hasta ${new Date(s.hasta).toLocaleString()})` : 'No'}\nAvisos: ${s ? s.avisos : 0}/3`);
    return true;
  }

  if (!esDueño) return false;

  if (texto.startsWith('+pal ')) {
    const match = texto.match(/^\+pal\s+"(.+)"$/);
    if (!match) { await enviarGrupo(grupoId, '❌ Formato: +pal "palabra"'); return true; }
    const palabra = match[1].toLowerCase();
    const cfg = configGrupo(grupoId);
    if (!cfg.palabras.includes(palabra)) { cfg.palabras.push(palabra); guardarDatos(); await enviarGrupo(grupoId, `✅ Palabra agregada: "${palabra}"`); }
    else await enviarGrupo(grupoId, '⚠️ La palabra ya está en la lista.');
    return true;
  }
  if (texto.startsWith('-pal ')) {
    const match = texto.match(/^-pal\s+"(.+)"$/);
    if (!match) { await enviarGrupo(grupoId, '❌ Formato: -pal "palabra"'); return true; }
    const palabra = match[1].toLowerCase();
    const cfg = configGrupo(grupoId);
    const idx = cfg.palabras.indexOf(palabra);
    if (idx !== -1) { cfg.palabras.splice(idx, 1); guardarDatos(); await enviarGrupo(grupoId, `✅ Palabra eliminada: "${palabra}"`); }
    else await enviarGrupo(grupoId, '⚠️ La palabra no está en la lista.');
    return true;
  }
  if (texto === '+lin') { configGrupo(grupoId).linksActivo = true; guardarDatos(); await enviarGrupo(grupoId, '✅ Filtro de links ACTIVADO.'); return true; }
  if (texto === '-lin') { configGrupo(grupoId).linksActivo = false; guardarDatos(); await enviarGrupo(grupoId, '✅ Filtro de links DESACTIVADO.'); return true; }

  if (texto.startsWith('.sus ')) {
    const match = texto.match(/^\.sus\s+@(\d+)\s+(\d+)$/);
    const m = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
    if (!match || !m) { await enviarGrupo(grupoId, '❌ Formato: .sus @usuario 1'); return true; }
    const dias = parseInt(match[2], 10);
    const jidReal = obtenerJidReal(m, null);
    if (esDueno(jidReal)) { await enviarGrupo(grupoId, '❌ No puedes suspender al dueño.'); return true; }
    if (!datos.suspendidos[grupoId]) datos.suspendidos[grupoId] = {};
    datos.suspendidos[grupoId][jidReal] = { hasta: Date.now() + dias * 86400000, avisos: 0 };
    guardarDatos();
    await enviarGrupo(grupoId, `✅ @${numeroDeJid(jidReal)} suspendido por ${dias} día(s).`, [jidReal]);
    return true;
  }
  if (texto.startsWith('.qui ')) {
    const m = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
    if (!m) { await enviarGrupo(grupoId, '❌ Debes mencionar a un usuario.'); return true; }
    const jidReal = obtenerJidReal(m, null);
    if (datos.suspendidos[grupoId]?.[jidReal]) { delete datos.suspendidos[grupoId][jidReal]; guardarDatos(); await enviarGrupo(grupoId, `✅ Suspensión quitada a @${numeroDeJid(jidReal)}.`, [jidReal]); }
    else await enviarGrupo(grupoId, '⚠️ El usuario no está suspendido.');
    return true;
  }
  if (texto === '.cie') { try { await sock.groupSettingUpdate(grupoId, 'announcement'); await enviarGrupo(grupoId, '🔒 Grupo cerrado.'); } catch (e) { await enviarGrupo(grupoId, '❌ No pude cerrar (¿soy admin?).'); } return true; }
  if (texto === '.abr') { try { await sock.groupSettingUpdate(grupoId, 'not_announcement'); await enviarGrupo(grupoId, '🔓 Grupo abierto.'); } catch (e) { await enviarGrupo(grupoId, '❌ No pude abrir (¿soy admin?).'); } return true; }
  if (texto === '.pin') { await enviarGrupo(grupoId, '📌 Mensaje fijado (simulado).'); return true; }
  if (texto === '.bor') {
    const ctx = msg.message?.extendedTextMessage?.contextInfo;
    if (!ctx?.quotedMessage) { await enviarGrupo(grupoId, '❌ Debes responder a un mensaje.'); return true; }
    try { await sock.sendMessage(grupoId, { delete: { remoteJid: grupoId, fromMe: false, id: ctx.stanzaId, participant: ctx.participant } }); await enviarGrupo(grupoId, '🗑️ Mensaje borrado.'); }
    catch (e) { await enviarGrupo(grupoId, '❌ No pude borrar.'); }
    return true;
  }
  return false;
}

// ==================== FILTROS ====================
async function aplicarFiltros(msg, grupoId, texto, remitenteReal) {
  if (esDueno(remitenteReal)) return false;
  const cfg = configGrupo(grupoId);

  if (cfg.palabras.length > 0) {
    const t = texto.toLowerCase();
    for (const p of cfg.palabras) {
      if (t.includes(p)) { await borrarMensaje(grupoId, msg.key, '🚫 Mensaje borrado: contiene palabra prohibida.'); return true; }
    }
  }
  if (cfg.linksActivo && /(https?:\/\/|www\.|t\.me\/)/i.test(texto)) {
    await borrarMensaje(grupoId, msg.key, '🔗 Links no permitidos.'); return true;
  }
  const s = datos.suspendidos[grupoId]?.[remitenteReal];
  if (s && s.hasta > Date.now()) {
    await borrarMensaje(grupoId, msg.key, null);
    const avisos = s.avisos + 1;
    if (avisos <= 3) {
      await enviarGrupo(grupoId, `⚠️ AVISO (${avisos}/3): @${numeroDeJid(remitenteReal)} estás suspendido.`, [remitenteReal]);
      datos.suspendidos[grupoId][remitenteReal].avisos = avisos; guardarDatos();
    } else await enviarGrupo(grupoId, `🚫 @${numeroDeJid(remitenteReal)} ha superado el límite de avisos.`, [remitenteReal]);
    return true;
  } else if (s && s.hasta <= Date.now()) { delete datos.suspendidos[grupoId][remitenteReal]; guardarDatos(); }

  if (!datos.antiFlood[grupoId]) datos.antiFlood[grupoId] = {};
  if (!datos.antiFlood[grupoId][remitenteReal]) datos.antiFlood[grupoId][remitenteReal] = [];
  const ahora = Date.now();
  const tiempos = datos.antiFlood[grupoId][remitenteReal].filter(t => ahora - t < 10000);
  tiempos.push(ahora);
  datos.antiFlood[grupoId][remitenteReal] = tiempos;
  if (tiempos.length >= 5) { await borrarMensaje(grupoId, msg.key, '🚫 Anti-flood: demasiados mensajes.'); return true; }

  if (msg.message?.stickerMessage || msg.message?.imageMessage) {
    const hash = msg.key.id;
    if (!datos.antiSpam[grupoId]) datos.antiSpam[grupoId] = {};
    if (!datos.antiSpam[grupoId][remitenteReal]) datos.antiSpam[grupoId][remitenteReal] = { hash: '', contador: 0 };
    const r = datos.antiSpam[grupoId][remitenteReal];
    if (r.hash === hash) { r.contador++; if (r.contador >= 3) { await borrarMensaje(grupoId, msg.key, '🚫 Anti-spam: contenido repetido.'); r.contador = 0; return true; } }
    else { r.hash = hash; r.contador = 1; }
  }
  const mentions = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
  if (mentions.length > 5) { await borrarMensaje(grupoId, msg.key, '🚫 Anti-mención masiva.'); return true; }
  return false;
}

// ==================== MANEJO ====================
async function manejarMensaje(msg) {
  try {
    if (msg.key.fromMe) return;
    const grupoId = msg.key.remoteJid;
    if (!grupoId.endsWith('@g.us')) return;
    const texto = msg.message?.conversation || msg.message?.extendedTextMessage?.text || msg.message?.imageMessage?.caption || msg.message?.videoMessage?.caption || '';
    const remitenteReal = obtenerJidReal(msg.key.participant, msg.key.participantAlt);
    if (esDueno(remitenteReal)) {
      if (texto.startsWith('.') || texto.startsWith('+') || texto.startsWith('-')) await manejarComando(msg, grupoId, texto);
      return;
    }
    const filtrado = await aplicarFiltros(msg, grupoId, texto, remitenteReal);
    if (filtrado) return;
  } catch (e) {}
}

async function manejarParticipantes(update) {
  try {
    const { id, participants, action } = update;
    if (action === 'add') for (const jid of participants) await enviarGrupo(id, `👋 Bienvenido @${numeroDeJid(jid)}, lee las reglas con .reg`, [jid]);
    else if (action === 'remove') for (const jid of participants) await enviarGrupo(id, `👋 Se fue @${numeroDeJid(jid)}`, [jid]);
  } catch (e) {}
}

// ==================== INICIO ====================
async function iniciarBot() {
  cargarDatos();
  const { state, saveCreds } = await useMultiFileAuthState(CARPETA_AUTH);
  sock = makeWASocket({
    auth: state,
    logger: LOGGER,
    printQRInTerminal: false,
    browser: Browsers.ubuntu('Chrome')
  });
  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect } = update;

    if (connection === 'open') {
      console.log('✅ CONECTADO!');
      console.log('🔗 Vinculado correctamente. Podés usar los comandos.');
      codigoActual = null; // limpiar código usado
    }

    if (connection === 'connecting') {
      console.log('🔄 Conectando a WhatsApp...');
    }

    if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
      if (shouldReconnect && !reconectando) {
        reconectando = true;
        console.log('🔄 Desconectado. Reconectando en 5 segundos...');
        await delay(5000);
        reconectando = false;
        iniciarBot();
      } else {
        console.log('🚪 Sesión cerrada. Hacé deploy de nuevo para reconectar.');
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const m of messages) await manejarMensaje(m);
  });

  sock.ev.on('group-participants.update', manejarParticipantes);
  setInterval(guardarDatos, 60000);
}

iniciarBot().catch(e => console.error('❌ Error crítico:', e));
