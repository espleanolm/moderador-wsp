// ================= LIBRERIAS =================
const { default: creSocWsp, useMultiFileAuthState: usaEstSes } = require('@whiskeysockets/baileys')
const exp = require('express')
const pin = require('pino')
const fss = require('fs')

// ================= CONFIG - CAMBIA TU NUMERO ACA =================
// Sin +, sin espacios, sin guiones. Ej Argentina: 54 + 9 + tu numero
const MI_NUM = process.env.NUMERO || '5492646795440'
const NUM_ADM = ['5492646795440'] // TU NUMERO, sos vos el admin porque el bot usa tu numero

// ================= BANDERAS -> CODIGO =================
const BAN_A_COD = {
  '🇦🇷': '54', '🇪🇨': '593', '🇨🇴': '57', '🇲🇽': '52', '🇪🇸': '34',
  '🇵🇪': '51', '🇨🇱': '56', '🇻🇪': '58', '🇧🇷': '55', '🇧🇴': '591',
  '🇵🇾': '595', '🇺🇾': '598', '🇺🇸': '1', '🇩🇴': '1', '🇵🇦': '507',
  '🇨🇷': '506', '🇬🇹': '502', '🇭🇳': '504', '🇳🇮': '505', '🇸🇻': '503',
  '🇨🇺': '53', '🇵🇷': '1', '🇮🇹': '39', '🇫🇷': '33'
}
const COD_A_BAN = {}
for (let b in BAN_A_COD) COD_A_BAN[BAN_A_COD[b]] = b

// ================= DATOS =================
let dat = {
  con: {
    palabras: true, extranjeros: false, links: false,
    stickers: false, audios: false, videos: false, imagenes: false,
    documentos: false, multimedia: false
  },
  lis: {
    palabras: ["porno", "xxx"],
    links: [], // vacio = bloquea todos, con info = solo deja pasar esos
    extranjeros: ['54']
  },
  sus: {} // { "549...@s.whatsapp.net": { has: 123456, avi: 1 } }
}
if (fss.existsSync('datos.json')) dat = JSON.parse(fss.readFileSync('datos.json', 'utf-8'))
function guaDat() { fss.writeFileSync('datos.json', JSON.stringify(dat, null, 2)) }

function sacCom(tex) {
  const m = tex.match(/"([^"]*)"/)
  if (!m) return []
  return m[1].split(',').map(t => t.trim().toLowerCase()).filter(t => t !== '')
}
function sacMin(tex) {
  const par = tex.split(' ').filter(p => p.trim() !== '')
  const ult = par[par.length - 1]
  const num = parseInt(ult)
  if (!isNaN(num) && !ult.includes('@')) return num
  return 60
}
function sacBan(tex) {
  const ban = tex.match(/[\u{1F1E6}-\u{1F1FF}]{2}/gu)
  return ban || []
}

const app = exp()
app.get('/', (ped, res) => res.send('Bot activo'))
app.listen(process.env.PORT || 3000)

async function iniBot() {
  const { state: est, saveCreds: guaCre } = await usaEstSes('sesion')
  const con = creSocWsp({ auth: est, logger: pin({ level: 'silent' }), printQRInTerminal: false })

  if (!con.authState.creds.registered) {
    setTimeout(async () => {
      try {
        const cod = await con.requestPairingCode(MI_NUM)
        console.log('=== TU CODIGO ES: ' + cod + ' ===')
      } catch (e) { console.log('Error codigo:', e) }
    }, 3000)
  }

  con.ev.on('creds.update', guaCre)
  con.ev.on('connection.update', (act) => {
    if (act.connection === 'open') console.log('CONECTADO!')
    if (act.connection === 'close') { console.log('Desconectado...'); iniBot() }
  })

  // Cuando entra alguien nuevo - EXTRANJEROS
  con.ev.on('group-participants.update', async (eve) => {
    if (eve.action === 'add') {
      for (let par of eve.participants) {
        if (dat.con.extranjeros) {
          const esPer = dat.lis.extranjeros.some(cod => par.startsWith(cod))
          if (!esPer) { try { await con.groupParticipantsUpdate(eve.id, [par], 'remove') } catch (e) {} ; continue }
        }
      }
    }
  })

  con.ev.on('messages.upsert', async ({ messages: men }) => {
    const msg = men[0]
    if (!msg.message) return

    // === CORREGIDO: EL BOT USA TU NUMERO ===
    // Si el mensaje es mio, solo deja pasar los comandos
    // Si es un mensaje normal mio, no lo modera
    const esMio = msg.key.fromMe
    const texTemp = (msg.message.conversation || msg.message.extendedTextMessage?.text || "").toLowerCase().trim()
    if (esMio) {
      if (!texTemp.startsWith('+') && !texTemp.startsWith('-') && !texTemp.startsWith('.')) return
      // Si es comando mio, sigue abajo para ejecutarlo
    }

    const idGru = msg.key.remoteJid
    const esGru = idGru.endsWith('@g.us')
    // Si es mio, el que manda soy yo
    const quiMan = esMio ? (con.user.id) : (msg.key.participant || msg.key.remoteJid)
    const numLim = quiMan.split('@')[0]
    const texOri = (msg.message.conversation || msg.message.extendedTextMessage?.text || "")
    const tex = texOri.toLowerCase().trim()
    const texSinLow = texOri.trim()
    const menJid = msg.message.extendedTextMessage?.contextInfo?.mentionedJid || []

    // ================= COMANDOS - SOLO ADMINS =================
    // + / - SOLO: palabras, extranjeros, links (llevan info)
    // . TODO LO DEMAS: stickers, audios, videos, imagenes, documentos, multimedia, suspension, perdon, dame
    if (tex.startsWith('+') || tex.startsWith('-') || tex.startsWith('.')) {
      // Como el bot usa tu numero, si es mio ya sos admin. Si es de otro, tiene que estar en NUM_ADM
      if (!esMio && !NUM_ADM.includes(numLim)) return
      const miPri = numLim + '@s.whatsapp.net'
      const borCom = async () => { if (esGru) { try { await con.sendMessage(idGru, { delete: msg.key }) } catch (e) {} } }

      // ---------- +palabras "texto" / -palabras ----------
      if (tex.startsWith('+palabras') || tex.startsWith('-palabras')) {
        if (tex.startsWith('-')) {
          dat.con.palabras = false
          dat.lis.palabras = []
          guaDat()
          await con.sendMessage(miPri, { text: 'palabras DESACTIVADO y lista vaciada' })
        } else {
          dat.con.palabras = true
          const nue = sacCom(texSinLow)
          if (nue.length > 0) {
            for (let p of nue) if (!dat.lis.palabras.includes(p)) dat.lis.palabras.push(p)
            await con.sendMessage(miPri, { text: `Agregadas: ${nue.join(', ')}\nLista: ${dat.lis.palabras.join(', ')}` })
          } else {
            await con.sendMessage(miPri, { text: 'palabras ACTIVADO' })
          }
          guaDat()
        }
        await borCom(); return
      }

      // ---------- +extranjeros 🇦🇷 🇪🇨 / -extranjeros ----------
      if (tex.startsWith('+extranjeros') || tex.startsWith('-extranjeros')) {
        if (tex.startsWith('-')) {
          dat.con.extranjeros = false
          dat.lis.extranjeros = []
          guaDat()
          await con.sendMessage(miPri, { text: 'extranjeros DESACTIVADO y lista vaciada' })
        } else {
          const ban = sacBan(texSinLow)
          if (ban.length > 0) {
            dat.con.extranjeros = true
            for (let b of ban) {
              const cod = BAN_A_COD[b]
              if (cod && !dat.lis.extranjeros.includes(cod)) dat.lis.extranjeros.push(cod)
            }
            const banTxt = dat.lis.extranjeros.map(c => COD_A_BAN[c] || c).join(' ')
            guaDat()
            await con.sendMessage(miPri, { text: `extranjeros ACTIVADO\nSolo pueden entrar: ${banTxt}` })
          } else {
            dat.con.extranjeros = true
            guaDat()
            await con.sendMessage(miPri, { text: 'extranjeros ACTIVADO' })
          }
        }
        await borCom(); return
      }

      // ---------- +links "youtube" / +links (sin info = bloquea todos) / -links ----------
      if (tex.startsWith('+links') || tex.startsWith('-links')) {
        if (tex.startsWith('-')) {
          dat.con.links = false
          dat.lis.links = []
          guaDat()
          await con.sendMessage(miPri, { text: 'links DESACTIVADO y lista vaciada' })
        } else {
          dat.con.links = true
          const nue = sacCom(texSinLow)
          if (nue.length > 0) {
            for (let l of nue) if (!dat.lis.links.includes(l)) dat.lis.links.push(l)
            await con.sendMessage(miPri, { text: `links ACTIVADO\nSolo se permiten: ${dat.lis.links.join(', ')}\nTodo lo demas se bloquea` })
          } else {
            dat.lis.links = []
            await con.sendMessage(miPri, { text: 'links ACTIVADO\nSin lista = bloquea TODOS los links' })
          }
          guaDat()
        }
        await borCom(); return
      }

      if (tex.startsWith('+') || tex.startsWith('-')) return

      // ---------- .dame -> muestra TODO ----------
      if (tex.startsWith('.dame')) {
        let res = '📋 TODO LO QUE ESTA ACTIVO Y RELLENADO:\n\n'
        res += `palabras: ${dat.con.palabras ? 'ON' : 'OFF'}\nLista: ${dat.lis.palabras.join(', ') || 'vacia'}\n\n`
        res += `extranjeros: ${dat.con.extranjeros ? 'ON' : 'OFF'}\nPermitidos: ${dat.lis.extranjeros.map(c => COD_A_BAN[c] || c).join(' ') || 'ninguno'} (${dat.lis.extranjeros.join(', ') || 'vacio'})\n\n`
        if (dat.lis.links.length === 0) res += `links: ${dat.con.links ? 'ON - bloquea TODOS' : 'OFF'}\nLista: vacia (bloquea todos)\n\n`
        else res += `links: ${dat.con.links ? 'ON' : 'OFF'}\nSolo permite: ${dat.lis.links.join(', ')}\n\n`
        res += `stickers: ${dat.con.stickers ? 'ON' : 'OFF'}\n`
        res += `audios: ${dat.con.audios ? 'ON' : 'OFF'}\n`
        res += `videos: ${dat.con.videos ? 'ON' : 'OFF'}\n`
        res += `imagenes: ${dat.con.imagenes ? 'ON' : 'OFF'}\n`
        res += `documentos: ${dat.con.documentos ? 'ON' : 'OFF'}\n`
        res += `multimedia: ${dat.con.multimedia ? 'ON (videos+imagenes+documentos)' : 'OFF'}\n\n`
        res += `SUSPENDIDOS:\n`
        if (Object.keys(dat.sus).length === 0) res += 'Nadie suspendido'
        else {
          for (let jid in dat.sus) {
            const s = dat.sus[jid]
            const fal = Math.ceil((s.has - Date.now()) / 60000)
            res += `@${jid.split('@')[0]} - faltan ${fal} min - avisos ${s.avi}/3\n`
          }
        }
        await con.sendMessage(miPri, { text: res })
        await borCom(); return
      }

      // ---------- .suspension @usuario (minutos) ----------
      if (tex.startsWith('.suspension')) {
        let obj = menJid[0] || null
        if (!obj) {
          const numTex = texSinLow.match(/(\d{8,})/)
          if (numTex) obj = numTex[0] + '@s.whatsapp.net'
        }
        if (!obj) { await con.sendMessage(miPri, { text: 'Etiquetá a alguien. Ej: .suspension @usuario 30' }); await borCom(); return }
        const min = sacMin(texSinLow)
        dat.sus[obj] = { has: Date.now() + min * 60000, avi: 0 }
        guaDat()
        await con.sendMessage(miPri, { text: `Suspendido ${obj.split('@')[0]} por ${min} min` })
        if (esGru) await con.sendMessage(idGru, { text: `⚠️ @${obj.split('@')[0]} fuiste suspendido por ${min} minutos.`, mentions: [obj] })
        await borCom(); return
      }

      // ---------- .perdon @usuario ----------
      if (tex.startsWith('.perdon')) {
        let obj = menJid[0] || null
        if (!obj) {
          const numTex = texSinLow.match(/(\d{8,})/)
          if (numTex) obj = numTex[0] + '@s.whatsapp.net'
        }
        if (obj && dat.sus[obj]) {
          delete dat.sus[obj]; guaDat()
          await con.sendMessage(miPri, { text: `Perdonado ${obj.split('@')[0]}` })
          if (esGru) await con.sendMessage(idGru, { text: `✅ @${obj.split('@')[0]} fue perdonado, ya puede hablar.`, mentions: [obj] })
        } else { await con.sendMessage(miPri, { text: 'Ese usuario no esta suspendido' }) }
        await borCom(); return
      }

      // ---------- .stickers .audios .videos .imagenes .documentos .multimedia ----------
      const sim = ['stickers', 'audios', 'videos', 'imagenes', 'documentos', 'multimedia']
      for (let s of sim) {
        if (tex.startsWith('.' + s)) {
          const prender = !tex.includes('off')
          dat.con[s] = prender
          guaDat()
          await con.sendMessage(miPri, { text: `${s} ${prender ? 'ACTIVADO' : 'DESACTIVADO'}` })
          await borCom(); return
        }
      }
      return
    }

    if (!esGru) return
    // Si es mio, no me modera nunca
    if (esMio) return
    if (NUM_ADM.includes(numLim)) return

    // ================= MODERACION =================
    let debBor = false
    let motSus = false

    // SUSPENSION: borra TODO
    if (dat.sus[quiMan]) {
      const sus = dat.sus[quiMan]
      if (Date.now() > sus.has) { delete dat.sus[quiMan]; guaDat() }
      else { debBor = true; motSus = true }
    }

    // PALABRAS
    if (dat.con.palabras && dat.lis.palabras.some(p => tex.includes(p))) debBor = true

    // LINKS: si lista vacia bloquea todos, si tiene lista solo deja pasar esos
    if (dat.con.links) {
      const tieneLink = /https?:\/\/|www\.|\.com|t\.me|youtube|instagram|tiktok|facebook/.test(tex)
      if (tieneLink) {
        if (dat.lis.links.length === 0) debBor = true
        else {
          const esPer = dat.lis.links.some(l => tex.includes(l))
          if (!esPer) debBor = true
        }
      }
    }

    // STICKERS / AUDIOS / VIDEOS / IMAGENES / DOCUMENTOS / MULTIMEDIA
    if (dat.con.stickers && msg.message.stickerMessage) debBor = true
    if (dat.con.audios && msg.message.audioMessage) debBor = true
    if (dat.con.videos && msg.message.videoMessage) debBor = true
    if (dat.con.imagenes && msg.message.imageMessage) debBor = true
    if (dat.con.documentos && msg.message.documentMessage) debBor = true
    if (dat.con.multimedia && (msg.message.videoMessage || msg.message.imageMessage || msg.message.documentMessage)) debBor = true

    if (debBor) {
      try {
        // === COMO EL BOT SOS VOS, SI VOS SOS ADMIN YA ES ADMIN ===
        // No hace falta hacer admin a nadie mas
        await con.sendMessage(idGru, { delete: msg.key })
        if (motSus) {
          const sus = dat.sus[quiMan]
          sus.avi++
          const falMin = Math.ceil((sus.has - Date.now()) / 60000)
          const falTex = falMin >= 60 ? `${Math.floor(falMin / 60)} hora(s) ${falMin % 60} min` : `${falMin} minutos`
          if (sus.avi >= 3) {
            await con.sendMessage(idGru, { text: `⚠️AVISO (3/3): @${numLim} superaste los 3 avisos, seras expulsado.`, mentions: [quiMan] })
            await con.groupParticipantsUpdate(idGru, [quiMan], 'remove')
            delete dat.sus[quiMan]
          } else {
            await con.sendMessage(idGru, { text: `⚠️AVISO (${sus.avi}/3): @${numLim} estás suspendido, envia mensajes después de completar tu tiempo fuera de ${falTex}.`, mentions: [quiMan] })
          }
          guaDat(); return
        }
      } catch (e) { console.log('No pude borrar, ¿sos admin del grupo?', e.message) }
    }
  })
}
iniBot()
