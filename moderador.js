/**
 * SISTEMA DE MODERACIÓN PARA WHATSAPP CON BAILEYS
 * - Vinculación por código de emparejamiento mostrado en consola.
 * - Servidor HTTP mínimo para Render Free.
 * - Sin rutas HTTP extra, sin base de datos (solo data.json).
 * - Comandos de 3 letras, filtros automáticos y persistencia.
 */

const {
  default: makeWASocket,
  useMultiFileAuthState,
  Browsers,
  DisconnectReason,
  delay
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const http = require('http');
const fs = require('fs');
const path = require('path');

// ==================== CONFIGURACIÓN ====================
const NUMERO_DUENO = '5492646795440';
const JID_DUENO = `${NUMERO_DUENO}@s.whatsapp.net`;
const AUTH_DIR = 'auth';
const DATA_FILE = 'data.json';
const PORT = process.env.PORT || 3000;

// ==================== PERSISTENCIA ====================
let data = {
  palabras: {},       // { groupId: [palabras] }
  suspendidos: {},    // { groupId: { jid: { hasta, avisos } } }
  linksActivo: {}     // { groupId: boolean }
};

function cargarData() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const raw = fs.readFileSync(DATA_FILE, 'utf8');
      data = JSON.parse(raw);
      // Asegurar estructura mínima
      if (!data.palabras) data.palabras = {};
      if (!data.suspendidos) data.suspendidos = {};
      if (!data.linksActivo) data.linksActivo = {};
      console.log('📂 Datos cargados desde data.json');
    } else {
      guardarData();
      console.log('📂 data.json creado con estructura vacía');
    }
  } catch (err) {
    console.error('❌ Error cargando data.json:', err.message);
  }
}

function guardarData() {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
  } catch (err) {
    console.error('❌ Error guardando data.json:', err.message);
  }
}

// Guardar cada 30 segundos
setInterval(guardarData, 30000);

// ==================== SERVIDOR HTTP (RENDER) ====================
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('ok');
});
server.listen(PORT, () => {
  console.log(`🌐 HTTP escuchando en puerto ${PORT}`);
});

// ==================== UTILIDADES ====================
function obtenerJidReal(participant, participantAlt) {
  // Si participantAlt termina en @s.whatsapp.net, es el número real.
  if (participantAlt && participantAlt.endsWith('@s.whatsapp.net')) {
    return participantAlt;
  }
  return participant;
}

function esDueno(jid) {
  return jid === JID_DUENO;
}

function formatearCodigo(code) {
  // El código suele venir como 8 caracteres. Insertar guion en medio.
  if (code.length === 8) {
    return `${code.slice(0, 4)}-${code.slice(4)}`;
  }
  return code;
}

// ==================== MOSTRAR CÓDIGO ====================
function mostrarCodigo(code) {
  const codeFormateado = formatearCodigo(code);
  console.log('==========================================');
  console.log(`📱 CODIGO DE VINCULACION: ${codeFormateado}`);
  console.log('⏱️  TIENES 60 SEGUNDOS PARA INGRESARLO');
  console.log('📲 WhatsApp > Dispositivos vinculados > ');
  console.log('   Vincular con número de teléfono');
  console.log('==========================================');
}

// ==================== SOLICITAR CÓDIGO CON REINTENTOS ====================
async function solicitarCodigo(sock, intento = 1) {
  try {
    const code = await sock.requestPairingCode(NUMERO_DUENO);
    mostrarCodigo(code);
    // Advertencia después de 60 segundos
    setTimeout(() => {
      console.log('⚠️ El código puede haber vencido');
    }, 60000);
  } catch (err) {
    console.error(`❌ Error solicitando código (intento ${intento}):`, err.message);
    if (intento < 3) {
      console.log('🔄 Reintentando en 5 segundos...');
      await delay(5000);
      await solicitarCodigo(sock, intento + 1);
    } else {
      console.error('❌ No se pudo solicitar el código después de 3 intentos.');
    }
  }
}

// ==================== CONEXIÓN WHATSAPP ====================
let sock = null;
let codigoSolicitado = false;
let reconectando = false;

async function connectToWhatsApp() {
  try {
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    const logger = pino({ level: 'silent' });

    sock = makeWASocket({
      auth: state,
      logger,
      browser: Browsers.ubuntu('Chrome'),
      printQRInTerminal: false
    });

    // Guardar credenciales en cada actualización
    sock.ev.on('creds.update', saveCreds);

    // Manejo de conexión
    sock.ev.on('connection.update', async (update) => {
      try {
        const { connection, lastDisconnect } = update;

        // Si el socket está conectando o envía QR y NO está registrado, pedir código.
        if ((connection === 'connecting' || connection === 'qr') && !state.creds.registered && !codigoSolicitado) {
          codigoSolicitado = true;
          await solicitarCodigo(sock);
        }

        if (connection === 'open') {
          console.log('✅ CONECTADO!');
          codigoSolicitado = false; // reset para futuras reconexiones
        }

        if (connection === 'close') {
          const statusCode = lastDisconnect?.error?.output?.statusCode;
          const loggedOut = statusCode === DisconnectReason.loggedOut;

          if (loggedOut) {
            console.log('🚪 Sesión cerrada (loggedOut). No se reconecta.');
            return;
          }

          // Solo reconectar si YA está registrado.
          if (state.creds.registered && !reconectando) {
            reconectando = true;
            console.log('🔄 Reconectando en 5 segundos...');
            await delay(5000);
            reconectando = false;
            await connectToWhatsApp();
          } else if (!state.creds.registered) {
            console.log('🛑 No registrado. No se reconecta para no invalidar el código.');
          }
        }
      } catch (err) {
        console.error('❌ Error en connection.update:', err.message);
      }
    });

    // ==================== EVENTOS DE MENSAJES ====================
    sock.ev.on('messages.upsert', async (m) => {
      try {
        const msg = m.messages[0];
        if (!msg) return;
        if (!msg.key.remoteJid) return;

        const groupId = msg.key.remoteJid;
        // Solo grupos
        if (!groupId.endsWith('@g.us')) return;

        // Obtener JID real (soporte LID)
        const participant = msg.key.participant || msg.key.remoteJid;
        const participantAlt = msg.key.participantAlt || null;
        const jidReal = obtenerJidReal(participant, participantAlt);

        // Ignorar mensajes propios del bot (fromMe) PERO permitir comandos del dueño.
        // Si fromMe es true y NO es un comando, ignorar.
        const texto = msg.message?.conversation || msg.message?.extendedTextMessage?.text || '';
        const esComando = texto.startsWith('.') || texto.startsWith('+') || texto.startsWith('-');

        if (msg.key.fromMe && !esComando) {
          return; // mensaje del bot, ignorar
        }

        // Si es comando, solo el dueño puede ejecutarlo
        if (esComando) {
          if (!esDueno(jidReal)) {
            // No es el dueño, ignorar comandos
            return;
          }
          await procesarComando(msg, groupId, jidReal);
          return;
        }

        // Si el dueño habla, no aplicar filtros
        if (esDueno(jidReal)) return;

        // Aplicar filtros automáticos
        await aplicarFiltros(msg, groupId, jidReal, texto);

      } catch (err) {
        console.error('❌ Error en messages.upsert:', err.message);
      }
    });

    // ==================== BIENVENIDA / DESPEDIDA ====================
    sock.ev.on('group-participants.update', async (update) => {
      try {
        const { id, participants, action } = update;
        if (!id.endsWith('@g.us')) return;

        for (const p of participants) {
          const jidReal = obtenerJidReal(p.id, p.phoneNumber || null);
          if (action === 'add') {
            await sock.sendMessage(id, {
              text: `Bienvenido @${jidReal.split('@')[0]}, lee las reglas con .reg`,
              mentions: [jidReal]
            });
          } else if (action === 'remove') {
            await sock.sendMessage(id, {
              text: `Se fue @${jidReal.split('@')[0]}`,
              mentions: [jidReal]
            });
          }
        }
      } catch (err) {
        console.error('❌ Error en group-participants.update:', err.message);
      }
    });

  } catch (err) {
    console.error('❌ Error en connectToWhatsApp:', err.message);
  }
}

// ==================== PROCESAMIENTO DE COMANDOS ====================
async function procesarComando(msg, groupId, jidReal) {
  try {
    const texto = msg.message?.conversation || msg.message?.extendedTextMessage?.text || '';
    const partes = texto.trim().split(/\s+/);
    const cmd = partes[0];

    // Solo comandos de 3 letras (o +pal, -pal, +lin, -lin)
    const comandosValidos = ['.dam', '.reg', '.ayu', '.inf', '.cie', '.abr', '.pin', '.bor', '.sus', '.qui', '+pal', '-pal', '+lin', '-lin'];
    if (!comandosValidos.includes(cmd)) return;

    // ========== COMANDOS DE ESTADO Y AYUDA ==========
    if (cmd === '.dam') {
      const palabras = (data.palabras[groupId] || []).length;
      const suspendidos = Object.keys(data.suspendidos[groupId] || {}).length;
      const links = data.linksActivo[groupId] ? 'ON' : 'OFF';
      await sock.sendMessage(groupId, {
        text: `📊 Estado:\nPalabras prohibidas: ${palabras}\nLinks: ${links}\nSuspendidos: ${suspendidos}`
      });
    }

    if (cmd === '.reg') {
      await sock.sendMessage(groupId, {
        text: '📜 Reglas del grupo:\n1. No palabras prohibidas\n2. No links (si está activo)\n3. No spam ni flood\n4. No menciones masivas\n5. Respeta a los demás'
      });
    }

    if (cmd === '.ayu') {
      await sock.sendMessage(groupId, {
        text: '🤖 Comandos disponibles:\n.dam - Estado\n.reg - Reglas\n.ayu - Ayuda\n.inf @usuario - Info usuario\n.cie - Cerrar grupo\n.abr - Abrir grupo\n.pin - Fijar mensaje\n.bor - Borrar mensaje\n+pal "palabra" - Agregar palabra\n-pal "palabra" - Quitar palabra\n+lin - Activar links\n-lin - Desactivar links\n.sus @usuario 1 - Suspender X días\n.qui @usuario - Quitar suspensión'
      });
    }

    // ========== INFO DE USUARIO ==========
    if (cmd === '.inf') {
      const mentioned = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
      if (mentioned.length === 0) return;
      const target = obtenerJidReal(mentioned[0], null);
      const susp = data.suspendidos[groupId]?.[target];
      const suspendido = susp && susp.hasta > Date.now();
      const avisos = susp ? susp.avisos : 0;
      await sock.sendMessage(groupId, {
        text: `ℹ️ Info de @${target.split('@')[0]}:\nNúmero: ${target.split('@')[0]}\nSuspendido: ${suspendido ? 'Sí' : 'No'}\nAvisos: ${avisos}`,
        mentions: [target]
      });
    }

    // ========== CERRAR / ABRIR GRUPO ==========
    if (cmd === '.cie') {
      await sock.groupSettingUpdate(groupId, 'announcement');
      await sock.sendMessage(groupId, { text: '🔒 Grupo cerrado. Solo admins pueden hablar.' });
    }

    if (cmd === '.abr') {
      await sock.groupSettingUpdate(groupId, 'not_announcement');
      await sock.sendMessage(groupId, { text: '🔓 Grupo abierto. Todos pueden hablar.' });
    }

    // ========== FIJAR / BORRAR MENSAJE ==========
    if (cmd === '.pin') {
      const quoted = msg.message?.extendedTextMessage?.contextInfo?.stanzaId;
      if (quoted) {
        await sock.sendMessage(groupId, { pin: { id: quoted, type: 1 } });
        await sock.sendMessage(groupId, { text: '📌 Mensaje fijado.' });
      }
    }

    if (cmd === '.bor') {
      const quoted = msg.message?.extendedTextMessage?.contextInfo?.stanzaId;
      if (quoted) {
        await sock.sendMessage(groupId, { delete: { remoteJid: groupId, fromMe: false, id: quoted, participant: msg.key.participant } });
        await sock.sendMessage(groupId, { text: '🗑️ Mensaje borrado.' });
      }
    }

    // ========== PALABRAS PROHIBIDAS ==========
    if (cmd === '+pal') {
      const match = texto.match(/\+pal\s+"(.+?)"/);
      if (match) {
        const palabra = match[1].toLowerCase();
        if (!data.palabras[groupId]) data.palabras[groupId] = [];
        if (!data.palabras[groupId].includes(palabra)) {
          data.palabras[groupId].push(palabra);
          guardarData();
          await sock.sendMessage(groupId, { text: `✅ Palabra "${palabra}" agregada.` });
        }
      }
    }

    if (cmd === '-pal') {
      const match = texto.match(/-pal\s+"(.+?)"/);
      if (match) {
        const palabra = match[1].toLowerCase();
        if (data.palabras[groupId]) {
          data.palabras[groupId] = data.palabras[groupId].filter(p => p !== palabra);
          guardarData();
          await sock.sendMessage(groupId, { text: `✅ Palabra "${palabra}" eliminada.` });
        }
      }
    }

    // ========== FILTRO DE LINKS ==========
    if (cmd === '+lin') {
      data.linksActivo[groupId] = true;
      guardarData();
      await sock.sendMessage(groupId, { text: '🔗 Filtro de links ACTIVADO.' });
    }

    if (cmd === '-lin') {
      data.linksActivo[groupId] = false;
      guardarData();
      await sock.sendMessage(groupId, { text: '🔗 Filtro de links DESACTIVADO.' });
    }

    // ========== SUSPENSIÓN ==========
    if (cmd === '.sus') {
      const mentioned = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
      if (mentioned.length === 0) return;
      const target = obtenerJidReal(mentioned[0], null);
      const dias = parseInt(partes[2]) || 1;
      const hasta = Date.now() + dias * 24 * 60 * 60 * 1000;
      if (!data.suspendidos[groupId]) data.suspendidos[groupId] = {};
      data.suspendidos[groupId][target] = { hasta, avisos: 0 };
      guardarData();
      await sock.sendMessage(groupId, {
        text: `⛔ @${target.split('@')[0]} suspendido por ${dias} día(s).`,
        mentions: [target]
      });
    }

    if (cmd === '.qui') {
      const mentioned = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
      if (mentioned.length === 0) return;
      const target = obtenerJidReal(mentioned[0], null);
      if (data.suspendidos[groupId]?.[target]) {
        delete data.suspendidos[groupId][target];
        guardarData();
        await sock.sendMessage(groupId, {
          text: `✅ Suspensión de @${target.split('@')[0]} levantada.`,
          mentions: [target]
        });
      }
    }

  } catch (err) {
    console.error('❌ Error en procesarComando:', err.message);
  }
}

// ==================== FILTROS AUTOMÁTICOS ====================
async function aplicarFiltros(msg, groupId, jidReal, texto) {
  try {
    // 1. Palabras prohibidas
    const palabras = data.palabras[groupId] || [];
    for (const palabra of palabras) {
      if (texto.toLowerCase().includes(palabra)) {
        await sock.sendMessage(groupId, { delete: { remoteJid: groupId, fromMe: false, id: msg.key.id, participant: msg.key.participant } });
        await sock.sendMessage(groupId, { text: 'Mensaje borrado: contiene palabra prohibida' });
        return;
      }
    }

    // 2. Links
    if (data.linksActivo[groupId]) {
      const linkRegex = /(https?:\/\/|www\.|t\.me)/i;
      if (linkRegex.test(texto)) {
        await sock.sendMessage(groupId, { delete: { remoteJid: groupId, fromMe: false, id: msg.key.id, participant: msg.key.participant } });
        await sock.sendMessage(groupId, { text: 'Links no permitidos' });
        return;
      }
    }

    // 3. Suspensión
    const susp = data.suspendidos[groupId]?.[jidReal];
    if (susp) {
      if (susp.hasta > Date.now()) {
        susp.avisos = (susp.avisos || 0) + 1;
        guardarData();
        await sock.sendMessage(groupId, { delete: { remoteJid: groupId, fromMe: false, id: msg.key.id, participant: msg.key.participant } });
        if (susp.avisos >= 3) {
          await sock.sendMessage(groupId, { text: `@${jidReal.split('@')[0]} ha superado el límite de avisos.`, mentions: [jidReal] });
        } else {
          await sock.sendMessage(groupId, { text: `AVISO (${susp.avisos}/3): @${jidReal.split('@')[0]} estas suspendido`, mentions: [jidReal] });
        }
        return;
      } else {
        // Expiró la suspensión
        delete data.suspendidos[groupId][jidReal];
        guardarData();
      }
    }

    // 4. Anti-flood: 5 mensajes en 10 segundos
    if (!global.floodMap) global.floodMap = new Map();
    const keyFlood = `${groupId}:${jidReal}`;
    const ahora = Date.now();
    if (!global.floodMap.has(keyFlood)) global.floodMap.set(keyFlood, []);
    const timestamps = global.floodMap.get(keyFlood).filter(t => ahora - t < 10000);
    timestamps.push(ahora);
    global.floodMap.set(keyFlood, timestamps);
    if (timestamps.length >= 5) {
      await sock.sendMessage(groupId, { delete: { remoteJid: groupId, fromMe: false, id: msg.key.id, participant: msg.key.participant } });
      await sock.sendMessage(groupId, { text: 'Anti-flood: demasiados mensajes en poco tiempo' });
      return;
    }

    // 5. Anti-spam: mismo sticker/imagen 3 veces seguidas
    if (msg.message?.stickerMessage || msg.message?.imageMessage) {
      if (!global.spamMap) global.spamMap = new Map();
      const keySpam = `${groupId}:${jidReal}`;
      const tipo = msg.message.stickerMessage ? 'sticker' : 'image';
      const hash = msg.message.stickerMessage?.fileSha256 || msg.message.imageMessage?.fileSha256;
      if (!global.spamMap.has(keySpam)) global.spamMap.set(keySpam, { tipo, hash, count: 0 });
      const entry = global.spamMap.get(keySpam);
      if (entry.tipo === tipo && entry.hash === hash) {
        entry.count++;
      } else {
        entry.tipo = tipo;
        entry.hash = hash;
        entry.count = 1;
      }
      if (entry.count >= 3) {
        await sock.sendMessage(groupId, { delete: { remoteJid: groupId, fromMe: false, id: msg.key.id, participant: msg.key.participant } });
        await sock.sendMessage(groupId, { text: 'Anti-spam: mismo contenido repetido' });
        return;
      }
    }

    // 6. Anti-mención masiva (>5 menciones)
    const mentions = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
    if (mentions.length > 5) {
      await sock.sendMessage(groupId, { delete: { remoteJid: groupId, fromMe: false, id: msg.key.id, participant: msg.key.participant } });
      await sock.sendMessage(groupId, { text: 'Menciones masivas no permitidas' });
      return;
    }

  } catch (err) {
    console.error('❌ Error en aplicarFiltros:', err.message);
  }
}

// ==================== INICIO ====================
cargarData();
connectToWhatsApp();
