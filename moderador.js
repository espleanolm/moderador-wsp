const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, delay, Browsers } = require('@whiskeysockets/baileys'); // 👈 Browsers
const P = require('pino');
const fs = require('fs');
const path = require('path');
const http = require('http');

const NUMERO_DUENO = '5492646795440';
const ARCHIVO_DATOS = path.join(__dirname, 'data.json');
const CARPETA_AUTH = 'auth';
const LOGGER = P({ level: 'silent' });
const PORT = process.env.PORT || 3000;

http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('Moderador WSP activo');
}).listen(PORT, () => console.log(`🌐 HTTP escuchando en puerto ${PORT}`));

let sock = null;
let reconectando = false;
let codigoSolicitado = false;
let intentosCodigo = 0; // 👈 NUEVO: máximo 3 intentos

let datos = { grupos: {}, suspendidos: {}, antiFlood: {}, antiSpam: {}, metadataCache: {} };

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

const REGLAS_GRUPO = `📋 *REGLAS DEL GRUPO*\n1. No spam.\n2. No links sin permiso.\n3. No palabras prohibidas.\n4. Respeto entre miembros.\n5. Cualquier infracción será sancionada.`;

const AYUDA_CORTA = `🤖 *COMANDOS DISPONIBLES*\n.dam - Estado del bot\n.reg - Reglas del grupo\n.ayu - Esta ayuda\n.inf @usuario - Info del usuario\n.cie - Cerrar grupo (solo dueño)\n.abr - Abrir grupo (solo dueño)\n.pin - Fijar mensaje (responder)\n.bor - Borrar mensaje (responder, solo dueño)\n\n*Moderación (solo dueño)*\n+pal "palabra" - Agregar palabra prohibida\n-pal "palabra" - Quitar palabra prohibida\n+lin - Activar filtro de links\n-lin - Desactivar filtro de links\n.sus @usuario 1 - Suspender X días\n.qui @usuario - Quitar suspensión`;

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

// 👈 NUEVO: función que pide el código con reintentos controlados
async function pedirCodigo() {
  if (codigoSolicitado) return;
  codigoSolicitado = true;
  while (intentosCodigo < 3) {
    intentosCodigo++;
    try {
      await delay(1500);
      const codigo = await sock.requestPairingCode(NUMERO_DUENO);
      console.log(`📱 CODIGO DE VINCULACION: ${codigo}`);
      console.log('⏳ Esperando que vincules el dispositivo...');
      return; // éxito
    } catch (e) {
      console.log(`⚠️ Intento ${intentosCodigo}/3 fallido: ${e.message}`);
      if (intentosCodigo < 3) await delay(3000); // esperar antes de reintentar
    }
  }
  console.log('❌ No se pudo obtener el código. Hacé Manual Deploy en Render para reintentar.');
  codigoSolicitado = false; // permitir reintento en próximo deploy
  intentosCodigo = 0;
}

async function iniciarBot() {
  cargarDatos();
  const { state, saveCreds } = await useMultiFileAuthState(CARPETA_AUTH);
  sock = makeWASocket({
    auth: state,
    logger: LOGGER,
    printQRInTerminal: false,
    browser: Browsers.ubuntu('Chrome') // 👈 NUEVO: browser válido
  });
  sock.ev.on('creds.update', saveCreds);

  // 👈 NUEVO: pedir el código apenas se crea el socket, sin esperar 'open'
  if (!sock.authState.creds.registered) {
    pedirCodigo(); // no await, se ejecuta en paralelo
  }

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect } = update;

    if (connection === 'open') {
      console.log('✅ CONECTADO!');
    }

    if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
      if (shouldReconnect && !reconectando && sock.authState.creds.registered) {
        reconectando = true;
        console.log('🔄 Reconectando en 5 segundos...');
        await delay(5000);
        reconectando = false;
        iniciarBot();
      } else if (!sock.authState.creds.registered) {
        console.log('⏸️ Aún no vinculado. Esperando que ingreses el código...');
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
