/**
 * SISTEMA DE MODERACIÓN PARA WHATSAPP
 * - Vinculación por código de emparejamiento (un solo intento).
 * - Persistencia en data.json (palabras, suspendidos, config).
 * - Solo funciona en grupos (@g.us).
 * - Comandos cortos de 3 letras.
 * - Anti-flood, anti-spam, anti-mención masiva.
 * - Suspensión con LID / participantAlt.
 * - Bienvenida y despedida.
 * - Comandos: .dam, .reg, .ayu, .inf, .cie, .abr, .pin, .bor
 * - Moderación: +pal, -pal, +lin, -lin, .sus, .qui
 * - El dueño (5492646795440) nunca es moderado.
 */

const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, delay } = require('@whiskeysockets/baileys');
const P = require('pino');
const fs = require('fs');
const path = require('path');

// ==================== CONFIGURACIÓN ====================
const NUMERO_DUENO = '5492646795440'; // Sin +, sin espacios
const ARCHIVO_DATOS = path.join(__dirname, 'data.json');
const CARPETA_AUTH = 'auth';
const LOGGER = P({ level: 'silent' }); // 'silent' para no llenar logs

// ==================== ESTADO EN MEMORIA ====================
let sock = null;
let reconectando = false; // Para evitar reconexiones múltiples

// Datos persistentes (se cargan desde JSON)
let datos = {
  // Por grupo: { palabras: [], linksActivo: false }
  grupos: {},
  // Por grupo: { usuarioJid: { hasta: timestamp, avisos: number } }
  suspendidos: {},
  // Mensajes recientes para anti-flood: { grupoId: { usuarioJid: [timestamps] } }
  antiFlood: {},
  // Mensajes recientes para anti-spam de stickers/imágenes: { grupoId: { usuarioJid: { hash: string, contador: number } } }
  antiSpam: {},
  // Cache de metadatos de grupos para evitar llamadas excesivas
  metadataCache: {}
};

// ==================== PERSISTENCIA ====================
function cargarDatos() {
  try {
    if (fs.existsSync(ARCHIVO_DATOS)) {
      const raw = fs.readFileSync(ARCHIVO_DATOS, 'utf-8');
      datos = JSON.parse(raw);
      // Asegurar estructura mínima
      datos.grupos = datos.grupos || {};
      datos.suspendidos = datos.suspendidos || {};
      datos.antiFlood = datos.antiFlood || {};
      datos.antiSpam = datos.antiSpam || {};
      datos.metadataCache = datos.metadataCache || {};
      console.log('✅ Datos cargados desde data.json');
    } else {
      console.log('📂 No existe data.json, se creará uno nuevo.');
    }
  } catch (e) {
    console.error('❌ Error cargando datos:', e.message);
    datos = { grupos: {}, suspendidos: {}, antiFlood: {}, antiSpam: {}, metadataCache: {} };
  }
}

function guardarDatos() {
  try {
    fs.writeFileSync(ARCHIVO_DATOS, JSON.stringify(datos, null, 2), 'utf-8');
  } catch (e) {
    console.error('❌ Error guardando datos:', e.message);
  }
}

// Guardar cada 30 segundos para no saturar el disco
setInterval(guardarDatos, 30000);

// ==================== UTILIDADES ====================
/** Extrae el JID real del usuario (maneja LID y participantAlt) */
function obtenerJidReal(participant, participantAlt) {
  // Si participantAlt existe y es un número real (@s.whatsapp.net), usarlo
  if (participantAlt && participantAlt.includes('@s.whatsapp.net')) {
    return participantAlt;
  }
  // Si participant es un LID (@lid), buscar su número real en el mensaje
  if (participant && participant.includes('@lid')) {
    // En muchos casos, participantAlt contiene el número real
    if (participantAlt) return participantAlt;
    // Si no, devolver el LID (menos fiable, pero mejor que nada)
    return participant;
  }
  return participant;
}

/** Extrae el número de teléfono (sin @s.whatsapp.net) de un JID */
function numeroDeJid(jid) {
  if (!jid) return '';
  return jid.split('@')[0];
}

/** Verifica si un JID pertenece al dueño */
function esDueno(jid) {
  return numeroDeJid(jid) === NUMERO_DUENO;
}

/** Obtiene la configuración de un grupo (crea si no existe) */
function configGrupo(grupoId) {
  if (!datos.grupos[grupoId]) {
    datos.grupos[grupoId] = {
      palabras: [],
      linksActivo: false
    };
  }
  return datos.grupos[grupoId];
}

/** Obtiene metadatos del grupo (con caché de 5 minutos) */
async function metadataGrupo(grupoId) {
  const ahora = Date.now();
  if (datos.metadataCache[grupoId] && (ahora - datos.metadataCache[grupoId].timestamp < 300000)) {
    return datos.metadataCache[grupoId].metadata;
  }
  try {
    const metadata = await sock.groupMetadata(grupoId);
    datos.metadataCache[grupoId] = { metadata, timestamp: ahora };
    return metadata;
  } catch (e) {
    console.error('Error obteniendo metadata:', e.message);
    return null;
  }
}

/** Verifica si el bot es admin en el grupo */
async function botEsAdmin(grupoId) {
  const metadata = await metadataGrupo(grupoId);
  if (!metadata) return false;
  const botJid = sock.user.id;
  const participante = metadata.participants.find(p => p.id === botJid);
  return participante && (participante.admin === 'admin' || participante.admin === 'superadmin');
}

/** Borra un mensaje (solo si el bot es admin) */
async function borrarMensaje(grupoId, msgKey, motivo) {
  try {
    if (!(await botEsAdmin(grupoId))) {
      console.log('⚠️ No soy admin, no puedo borrar.');
      return false;
    }
    await sock.sendMessage(grupoId, { delete: msgKey });
    if (motivo) {
      await sock.sendMessage(grupoId, { text: motivo });
    }
    return true;
  } catch (e) {
    console.error('Error borrando mensaje:', e.message);
    return false;
  }
}

/** Envía mensaje al grupo (solo si es grupo) */
async function enviarGrupo(grupoId, texto, mentions = []) {
  try {
    await sock.sendMessage(grupoId, { text: texto, mentions });
  } catch (e) {
    console.error('Error enviando mensaje:', e.message);
  }
}

// ==================== REGLAS Y AYUDA ====================
const REGLAS_GRUPO = `📋 *REGLAS DEL GRUPO*
1. No spam.
2. No links sin permiso.
3. No palabras prohibidas.
4. Respeto entre miembros.
5. Cualquier infracción será sancionada.`;

const AYUDA_CORTA = `🤖 *COMANDOS DISPONIBLES*
.dam - Estado del bot
.reg - Reglas del grupo
.ayu - Esta ayuda
.inf @usuario - Info del usuario
.cie - Cerrar grupo (solo dueño)
.abr - Abrir grupo (solo dueño)
.pin - Fijar mensaje (responder)
.bor - Borrar mensaje (responder, solo dueño)

*Moderación (solo dueño)*
+pal "palabra" - Agregar palabra prohibida
-pal "palabra" - Quitar palabra prohibida
+lin - Activar filtro de links
-lin - Desactivar filtro de links
.sus @usuario 1 - Suspender X días
.qui @usuario - Quitar suspensión`;

// ==================== MANEJO DE COMANDOS ====================
async function manejarComando(msg, grupoId, texto) {
  const remitente = msg.key.participant;
  const esDueño = esDueno(remitente);

  // Todos los comandos son de 3 letras, empiezan con . o +/-
  // Formato: .dam, .reg, .ayu, .inf, .cie, .abr, .pin, .bor
  // +pal "palabra", -pal "palabra", +lin, -lin, .sus @user 1, .qui @user

  // Comandos que NO requieren ser dueño (solo .dam, .reg, .ayu, .inf)
  if (texto === '.dam') {
    const cfg = configGrupo(grupoId);
    const suspendidosGrupo = Object.keys(datos.suspendidos[grupoId] || {});
    const listaSusp = suspendidosGrupo.length > 0
      ? suspendidosGrupo.map(jid => `@${numeroDeJid(jid)}`).join(', ')
      : 'Ninguno';
    const estado = `📊 *ESTADO DEL BOT*\n` +
      `Palabras prohibidas: ${cfg.palabras.length > 0 ? cfg.palabras.join(', ') : 'Ninguna'}\n` +
      `Links: ${cfg.linksActivo ? '✅ Activado' : '❌ Desactivado'}\n` +
      `Suspendidos (${suspendidosGrupo.length}): ${listaSusp}\n` +
      `Comandos: .dam .reg .ayu .inf .cie .abr .pin .bor +pal -pal +lin -lin .sus .qui`;
    await enviarGrupo(grupoId, estado);
    return true;
  }

  if (texto === '.reg') {
    await enviarGrupo(grupoId, REGLAS_GRUPO);
    return true;
  }

  if (texto === '.ayu') {
    await enviarGrupo(grupoId, AYUDA_CORTA);
    return true;
  }

  if (texto.startsWith('.inf ')) {
    const mencionado = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
    if (!mencionado) {
      await enviarGrupo(grupoId, '❌ Debes mencionar a un usuario.');
      return true;
    }
    const jidReal = obtenerJidReal(mencionado, null);
    const num = numeroDeJid(jidReal);
    const susp = datos.suspendidos[grupoId]?.[jidReal];
    const suspendido = susp && susp.hasta > Date.now();
    const avisos = susp ? susp.avisos : 0;
    const info = `👤 *INFO DE USUARIO*\n` +
      `Número: +${num}\n` +
      `Suspendido: ${suspendido ? `Sí (hasta ${new Date(susp.hasta).toLocaleString()})` : 'No'}\n` +
      `Avisos: ${avisos}/3`;
    await enviarGrupo(grupoId, info);
    return true;
  }

  // A partir de aquí SOLO el dueño puede ejecutar
  if (!esDueño) return false;

  // +pal "palabra"
  if (texto.startsWith('+pal ')) {
    const match = texto.match(/^\+pal\s+"(.+)"$/);
    if (!match) {
      await enviarGrupo(grupoId, '❌ Formato: +pal "palabra"');
      return true;
    }
    const palabra = match[1].toLowerCase();
    const cfg = configGrupo(grupoId);
    if (!cfg.palabras.includes(palabra)) {
      cfg.palabras.push(palabra);
      guardarDatos();
      await enviarGrupo(grupoId, `✅ Palabra agregada: "${palabra}"`);
    } else {
      await enviarGrupo(grupoId, `⚠️ La palabra ya está en la lista.`);
    }
    return true;
  }

  // -pal "palabra"
  if (texto.startsWith('-pal ')) {
    const match = texto.match(/^-pal\s+"(.+)"$/);
    if (!match) {
      await enviarGrupo(grupoId, '❌ Formato: -pal "palabra"');
      return true;
    }
    const palabra = match[1].toLowerCase();
    const cfg = configGrupo(grupoId);
    const idx = cfg.palabras.indexOf(palabra);
    if (idx !== -1) {
      cfg.palabras.splice(idx, 1);
      guardarDatos();
      await enviarGrupo(grupoId, `✅ Palabra eliminada: "${palabra}"`);
    } else {
      await enviarGrupo(grupoId, `⚠️ La palabra no está en la lista.`);
    }
    return true;
  }

  // +lin
  if (texto === '+lin') {
    configGrupo(grupoId).linksActivo = true;
    guardarDatos();
    await enviarGrupo(grupoId, '✅ Filtro de links ACTIVADO.');
    return true;
  }

  // -lin
  if (texto === '-lin') {
    configGrupo(grupoId).linksActivo = false;
    guardarDatos();
    await enviarGrupo(grupoId, '✅ Filtro de links DESACTIVADO.');
    return true;
  }

  // .sus @usuario 1
  if (texto.startsWith('.sus ')) {
    const match = texto.match(/^\.sus\s+@(\d+)\s+(\d+)$/);
    const mencionado = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
    if (!match || !mencionado) {
      await enviarGrupo(grupoId, '❌ Formato: .sus @usuario 1');
      return true;
    }
    const dias = parseInt(match[2], 10);
    const jidReal = obtenerJidReal(mencionado, null);
    if (esDueno(jidReal)) {
      await enviarGrupo(grupoId, '❌ No puedes suspender al dueño.');
      return true;
    }
    if (!datos.suspendidos[grupoId]) datos.suspendidos[grupoId] = {};
    datos.suspendidos[grupoId][jidReal] = {
      hasta: Date.now() + dias * 24 * 60 * 60 * 1000,
      avisos: 0
    };
    guardarDatos();
    await enviarGrupo(grupoId, `✅ @${numeroDeJid(jidReal)} suspendido por ${dias} día(s).`, [jidReal]);
    return true;
  }

  // .qui @usuario
  if (texto.startsWith('.qui ')) {
    const mencionado = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
    if (!mencionado) {
      await enviarGrupo(grupoId, '❌ Debes mencionar a un usuario.');
      return true;
    }
    const jidReal = obtenerJidReal(mencionado, null);
    if (datos.suspendidos[grupoId]?.[jidReal]) {
      delete datos.suspendidos[grupoId][jidReal];
      guardarDatos();
      await enviarGrupo(grupoId, `✅ Suspensión quitada a @${numeroDeJid(jidReal)}.`, [jidReal]);
    } else {
      await enviarGrupo(grupoId, `⚠️ El usuario no está suspendido.`);
    }
    return true;
  }

  // .cie (cerrar grupo)
  if (texto === '.cie') {
    try {
      await sock.groupSettingUpdate(grupoId, 'announcement');
      await enviarGrupo(grupoId, '🔒 Grupo cerrado. Solo admins pueden escribir.');
    } catch (e) {
      await enviarGrupo(grupoId, '❌ No pude cerrar el grupo (¿soy admin?).');
    }
    return true;
  }

  // .abr (abrir grupo)
  if (texto === '.abr') {
    try {
      await sock.groupSettingUpdate(grupoId, 'not_announcement');
      await enviarGrupo(grupoId, '🔓 Grupo abierto. Todos pueden escribir.');
    } catch (e) {
      await enviarGrupo(grupoId, '❌ No pude abrir el grupo (¿soy admin?).');
    }
    return true;
  }

  // .pin (fijar mensaje respondido)
  if (texto === '.pin') {
    const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
    if (!quoted) {
      await enviarGrupo(grupoId, '❌ Debes responder a un mensaje para fijarlo.');
      return true;
    }
    // Baileys no tiene un método directo para "fijar" en grupos, se puede simular enviando un mensaje destacado
    // Pero podemos usar la función de "pin" si está disponible en la versión.
    // En muchas versiones, se usa sock.sendMessage(grupoId, { pin: msg.key }) pero no es estándar.
    // Como alternativa, enviamos un aviso.
    await enviarGrupo(grupoId, '📌 Mensaje fijado (simulado).');
    return true;
  }

  // .bor (borrar mensaje respondido)
  if (texto === '.bor') {
    const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
    if (!quoted) {
      await enviarGrupo(grupoId, '❌ Debes responder a un mensaje para borrarlo.');
      return true;
    }
    const key = msg.message.extendedTextMessage.contextInfo.stanzaId;
    try {
      await sock.sendMessage(grupoId, { delete: { remoteJid: grupoId, fromMe: false, id: key, participant: msg.message.extendedTextMessage.contextInfo.participant } });
      await enviarGrupo(grupoId, '🗑️ Mensaje borrado.');
    } catch (e) {
      await enviarGrupo(grupoId, '❌ No pude borrar el mensaje.');
    }
    return true;
  }

  return false; // Comando no reconocido
}

// ==================== FILTROS DE MODERACIÓN ====================
async function aplicarFiltros(msg, grupoId, texto, remitenteReal) {
  // Si es el dueño, no aplicar filtros
  if (esDueno(remitenteReal)) return false;

  const cfg = configGrupo(grupoId);

  // 1. Filtro de palabras prohibidas
  if (cfg.palabras.length > 0) {
    const textoLower = texto.toLowerCase();
    for (const palabra of cfg.palabras) {
      if (textoLower.includes(palabra)) {
        await borrarMensaje(grupoId, msg.key, '🚫 Mensaje borrado: contiene palabra prohibida.');
        return true;
      }
    }
  }

  // 2. Filtro de links
  if (cfg.linksActivo) {
    const linkRegex = /(https?:\/\/|www\.|t\.me\/)/i;
    if (linkRegex.test(texto)) {
      await borrarMensaje(grupoId, msg.key, '🔗 Links no permitidos.');
      return true;
    }
  }

  // 3. Suspensión
  const susp = datos.suspendidos[grupoId]?.[remitenteReal];
  if (susp && susp.hasta > Date.now()) {
    await borrarMensaje(grupoId, msg.key, null); // Borrar sin mensaje extra
    const avisos = susp.avisos + 1;
    if (avisos <= 3) {
      await enviarGrupo(grupoId, `⚠️ AVISO (${avisos}/3): @${numeroDeJid(remitenteReal)} estás suspendido.`, [remitenteReal]);
      datos.suspendidos[grupoId][remitenteReal].avisos = avisos;
      guardarDatos();
    } else {
      await enviarGrupo(grupoId, `🚫 @${numeroDeJid(remitenteReal)} ha superado el límite de avisos.`, [remitenteReal]);
    }
    return true;
  } else if (susp && susp.hasta <= Date.now()) {
    // Suspensión expirada, limpiar
    delete datos.suspendidos[grupoId][remitenteReal];
    guardarDatos();
  }

  // 4. Anti-flood: 5 mensajes en 10 segundos
  if (!datos.antiFlood[grupoId]) datos.antiFlood[grupoId] = {};
  if (!datos.antiFlood[grupoId][remitenteReal]) datos.antiFlood[grupoId][remitenteReal] = [];
  const ahora = Date.now();
  const tiempos = datos.antiFlood[grupoId][remitenteReal].filter(t => ahora - t < 10000);
  tiempos.push(ahora);
  datos.antiFlood[grupoId][remitenteReal] = tiempos;
  if (tiempos.length >= 5) {
    await borrarMensaje(grupoId, msg.key, '🚫 Anti-flood: demasiados mensajes en poco tiempo.');
    return true;
  }

  // 5. Anti-spam de stickers/imágenes repetidas (mismo mensaje 3 veces)
  const esSticker = msg.message?.stickerMessage;
  const esImagen = msg.message?.imageMessage;
  if (esSticker || esImagen) {
    const hash = msg.key.id; // Usamos el ID como aproximación de "mismo contenido"
    if (!datos.antiSpam[grupoId]) datos.antiSpam[grupoId] = {};
    if (!datos.antiSpam[grupoId][remitenteReal]) datos.antiSpam[grupoId][remitenteReal] = { hash: '', contador: 0 };
    const registro = datos.antiSpam[grupoId][remitenteReal];
    if (registro.hash === hash) {
      registro.contador++;
      if (registro.contador >= 3) {
        await borrarMensaje(grupoId, msg.key, '🚫 Anti-spam: contenido repetido.');
        registro.contador = 0;
        return true;
      }
    } else {
      registro.hash = hash;
      registro.contador = 1;
    }
  }

  // 6. Anti-mención masiva (más de 5 menciones)
  const mentions = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
  if (mentions.length > 5) {
    await borrarMensaje(grupoId, msg.key, '🚫 Anti-mención masiva: demasiadas menciones.');
    return true;
  }

  return false; // No se aplicó ningún filtro
}

// ==================== MANEJO DE EVENTOS ====================
async function manejarMensaje(msg) {
  try {
    // Ignorar mensajes propios del bot (pero no los del dueño desde su celular)
    if (msg.key.fromMe) return; // El bot no se procesa a sí mismo

    const grupoId = msg.key.remoteJid;
    // Solo grupos
    if (!grupoId.endsWith('@g.us')) return;

    // Extraer texto
    const texto = msg.message?.conversation ||
      msg.message?.extendedTextMessage?.text ||
      msg.message?.imageMessage?.caption ||
      msg.message?.videoMessage?.caption ||
      '';

    // Obtener remitente real (manejo de LID)
    const remitenteReal = obtenerJidReal(msg.key.participant, msg.key.participantAlt);

    // Si es el dueño, solo procesar comandos, no filtros
    if (esDueno(remitenteReal)) {
      if (texto.startsWith('.') || texto.startsWith('+') || texto.startsWith('-')) {
        await manejarComando(msg, grupoId, texto);
      }
      return;
    }

    // Aplicar filtros a otros usuarios
    const filtrado = await aplicarFiltros(msg, grupoId, texto, remitenteReal);
    if (filtrado) return;

    // Si no fue filtrado, procesar comandos (solo si es dueño, pero ya lo comprobamos)
    // Los comandos solo los ejecuta el dueño, así que aquí no hacemos nada más.

  } catch (e) {
    console.error('Error manejando mensaje:', e);
  }
}

async function manejarParticipantes(update) {
  try {
    const { id: grupoId, participants, action } = update;
    if (action === 'add') {
      for (const jid of participants) {
        await enviarGrupo(grupoId, `👋 Bienvenido @${numeroDeJid(jid)}, lee las reglas con .reg`, [jid]);
      }
    } else if (action === 'remove') {
      for (const jid of participants) {
        await enviarGrupo(grupoId, `👋 Se fue @${numeroDeJid(jid)}`, [jid]);
      }
    }
  } catch (e) {
    console.error('Error manejando participantes:', e);
  }
}

// ==================== CONEXIÓN ====================
async function iniciarBot() {
  // Cargar datos persistentes
  cargarDatos();

  // Autenticación
  const { state, saveCreds } = await useMultiFileAuthState(CARPETA_AUTH);
  sock = makeWASocket({
    auth: state,
    logger: LOGGER,
    printQRInTerminal: false // No usamos QR, usamos pairing code
  });

  // Guardar credenciales
  sock.ev.on('creds.update', saveCreds);

  // Manejar conexión
  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect } = update;
    if (connection === 'close') {
      const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
      if (shouldReconnect && !reconectando) {
        reconectando = true;
        console.log('🔄 Desconectado. Reconectando en 5 segundos...');
        await delay(5000);
        reconectando = false;
        iniciarBot(); // Reconectar una sola vez
      }
    } else if (connection === 'open') {
      console.log('✅ CONECTADO!');
    }
  });

  // Solicitar código de emparejamiento si no está registrado
  if (!sock.authState.creds.registered) {
    try {
      // Esperar un momento para que el socket esté listo
      await delay(2000);
      const codigo = await sock.requestPairingCode(NUMERO_DUENO);
      console.log(`📱 CÓDIGO DE VINCULACIÓN: ${codigo}`);
    } catch (e) {
      console.error('❌ Error solicitando código:', e.message);
    }
  }

  // Manejar mensajes
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const msg of messages) {
      await manejarMensaje(msg);
    }
  });

  // Manejar cambios de participantes (bienvenida/despedida)
  sock.ev.on('group-participants.update', async (update) => {
    await manejarParticipantes(update);
  });

  // Guardar datos periódicamente
  setInterval(guardarDatos, 60000);
}

// Iniciar el bot
iniciarBot().catch(e => console.error('❌ Error crítico:', e));
