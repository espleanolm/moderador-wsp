const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const P = require('pino');

const NUM_ADM = ['5492646795440'];
const NUM_PARA_VINCULAR = '5492646795440';

let palabras = [];
let linksActivo = false;
let suspendidos = {};
let advertencias = {};

async function start() {
    const { state, saveCreds } = await useMultiFileAuthState('auth');
    const sock = makeWASocket({
        logger: P({ level: 'silent' }),
        auth: state,
        printQRInTerminal: false,
        browser: ['moderador-wsp', 'Chrome', '1.0']
    });

    sock.ev.on('creds.update', saveCreds);

    if (!sock.authState.creds.registered) {
        try {
            const codigo = await sock.requestPairingCode(NUM_PARA_VINCULAR);
            console.log('CODIGO DE VINCULACION:', codigo);
        } catch (e) {
            console.log('Error pidiendo codigo:', e.message);
        }
    }

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect } = update;
        if (connection === 'close') {
            const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
            console.log('Conexion cerrada, reconectando...', shouldReconnect);
            if (shouldReconnect) start();
        } else if (connection === 'open') {
            console.log('CONECTADO!');
        }
    });

    sock.ev.on('messages.upsert', async ({ messages }) => {
        const m = messages[0];
        if (!m.message) return;

        const groupId = m.key.remoteJid;
        if (!groupId || !groupId.endsWith('@g.us')) return;

        const participant = m.key.participant || m.key.participantAlt || m.key.remoteJid;
        const numero = participant.split('@')[0];
        const numeroReal = m.key.participantAlt ? m.key.participantAlt.split('@')[0] : numero;

        if (m.key.fromMe && !m.key.participant) return;

        const esAdmin = NUM_ADM.includes(numero) || NUM_ADM.includes(numeroReal);

        const texto = (m.message.conversation || m.message.extendedTextMessage?.text || m.message.imageMessage?.caption || '').trim();
        if (!texto) return;

        const responderGrupo = async (txt, mention = []) => {
            await sock.sendMessage(groupId, { text: txt, mentions: mention });
        };

        const borrar = async () => {
            try { await sock.sendMessage(groupId, { delete: m.key }); } catch (e) {}
        };

        const getTarget = () => {
            const ctx = m.message.extendedTextMessage?.contextInfo;
            const mencionados = ctx?.mentionedJid || [];
            if (mencionados.length) return { jid: mencionados[0], num: mencionados[0].split('@')[0] };
            const numEnTexto = texto.match(/(\d{8,15})/);
            if (numEnTexto) return { jid: numEnTexto[1] + '@s.whatsapp.net', num: numEnTexto[1] };
            return null;
        };

        // ============ SOLO VOS - SOLO CORTOS ============
        if (esAdmin) {
            if (texto === '.dam') {
                await borrar();
                let msg = `📋 *ESTADO DEL BOT*\n\n`;
                msg += `*Palabras:* ${palabras.length ? palabras.join(', ') : 'ninguna'}\n`;
                msg += `*Links:* ${linksActivo ? 'ACTIVADOS' : 'DESACTIVADOS'}\n`;
                msg += `*Suspendidos:* ${Object.keys(suspendidos).length}\n`;
                for (let num of Object.keys(suspendidos)) {
                    msg += ` - @${num} por ${suspendidos[num].dias} dia(s)\n`;
                }
                msg += `\n*COMANDOS:*\n.dam\n+pal "x"\n-pal "x"\n+lin\n-lin\n.sus @usuario 1\n.qui @usuario`;
                await responderGrupo(msg);
                return;
            }

            if (texto.startsWith('+pal')) {
                const match = texto.match(/"([^"]+)"/);
                if (match) {
                    const p = match[1].toLowerCase();
                    if (!palabras.includes(p)) palabras.push(p);
                    await borrar();
                    await responderGrupo(`✅ Agregadas: ${p}`);
                } else {
                    await responderGrupo(`Usa asi: +pal "hola"`);
                }
                return;
            }

            if (texto.startsWith('-pal')) {
                const match = texto.match(/"([^"]+)"/);
                if (match) {
                    const p = match[1].toLowerCase();
                    palabras = palabras.filter(x => x !== p);
                    await borrar();
                    await responderGrupo(`✅ Quitadas: ${p}`);
                }
                return;
            }

            if (texto === '+lin') { linksActivo = true; await borrar(); await responderGrupo(`✅ Links ACTIVADOS`); return; }
            if (texto === '-lin') { linksActivo = false; await borrar(); await responderGrupo(`✅ Links DESACTIVADOS`); return; }

            if (texto.startsWith('.sus')) {
                const target = getTarget();
                const partes = texto.split(' ');
                let dias = parseInt(partes[partes.length - 1]);
                if (isNaN(dias)) dias = 1;
                if (!target) {
                    await responderGrupo(`⚠️ Tenes que mencionar: .sus @usuario 1`);
                    return;
                }
                suspendidos[target.num] = { hasta: Date.now() + dias * 24 * 60 * 60 * 1000, dias };
                if (target.jid !== target.num + '@s.whatsapp.net') suspendidos[target.jid.split('@')[0]] = suspendidos[target.num];
                advertencias[target.num] = 0;
                await borrar();
                await responderGrupo(`🔇 @${target.num} suspendido por ${dias} dia(s). Si habla se le borra.`, [target.jid]);
                return;
            }

            if (texto.startsWith('.qui')) {
                const target = getTarget();
                if (target) {
                    delete suspendidos[target.num];
                    delete suspendidos[target.jid.split('@')[0]];
                    delete advertencias[target.num];
                    await borrar();
                    await responderGrupo(`✅ @${target.num} ya no esta suspendido.`, [target.jid]);
                } else {
                    await responderGrupo(`⚠️ Tenes que mencionar: .qui @usuario`);
                }
                return;
            }

            // TUS MENSAJES NUNCA SE BORRAN
            return;
        }

        // ============ SUSPENDIDOS - SOLO LOS DEMAS ============
        const claveSusp = suspendidos[numero] ? numero : (suspendidos[numeroReal] ? numeroReal : null);
        if (claveSusp) {
            if (Date.now() > suspendidos[claveSusp].hasta) {
                delete suspendidos[claveSusp];
                delete advertencias[claveSusp];
            } else {
                await borrar();
                advertencias[claveSusp] = (advertencias[claveSusp] || 0) + 1;
                const count = advertencias[claveSusp];
                if (count >= 3) {
                    await responderGrupo(`🚫 @${claveSusp} superaste 3 avisos estando suspendido.`, [participant]);
                } else {
                    await responderGrupo(`⚠️AVISO (${count}/3): @${claveSusp} estas suspendido, no podes hablar.`, [participant]);
                }
                return;
            }
        }

        // ============ FILTRO PALABRAS - SOLO LOS DEMAS ============
        const textoLower = texto.toLowerCase();
        for (let p of palabras) {
            if (textoLower.includes(p)) {
                await borrar();
                await responderGrupo(`🚫 Mensaje borrado: contiene palabra prohibida.`);
                return;
            }
        }

        // ============ FILTRO LINKS - SOLO LOS DEMAS ============
        if (linksActivo) {
            if (textoLower.includes('http://') || textoLower.includes('https://') || textoLower.includes('www.') || textoLower.includes('t.me/')) {
                await borrar();
                await responderGrupo(`🚫 Links no permitidos.`);
                return;
            }
        }
    });
}

start();
