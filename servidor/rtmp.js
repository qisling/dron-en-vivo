// Recepción RTMP: lo justo para que DJI Pilot 2 publique video en este servidor.
// Solo acepta publicar (nunca reproducir). La clave de la dirección dice de qué dron se trata.
import { randomBytes } from 'node:crypto'

const TROZO_SALIDA = 4096
const VENTANA = 2_500_000
const MAX_MENSAJE = 8 * 1024 * 1024
const MAX_MENSAJE_SIN_CLAVE = 64 * 1024

/* ---------- AMF0 ---------- */

function leerAMF (b) {
  let p = 0
  const cadena = (n) => { const s = b.toString('utf8', p, p + n); p += n; return s }
  const objeto = () => {
    const o = {}
    while (p + 3 <= b.length) {
      const n = b.readUInt16BE(p); p += 2
      if (n === 0 && b[p] === 9) { p++; break }
      const clave = cadena(n)
      o[clave] = valor()
    }
    return o
  }
  const valor = () => {
    const tipo = b[p++]
    switch (tipo) {
      case 0: { const v = b.readDoubleBE(p); p += 8; return v }
      case 1: return b[p++] !== 0
      case 2: { const n = b.readUInt16BE(p); p += 2; return cadena(n) }
      case 3: return objeto()
      case 5: case 6: return null
      case 8: p += 4; return objeto()
      case 10: { const n = Math.min(b.readUInt32BE(p), 1000); p += 4; return Array.from({ length: n }, valor) }
      case 11: { const v = b.readDoubleBE(p); p += 10; return v }
      case 12: { const n = b.readUInt32BE(p); p += 4; return cadena(n) }
      default: throw new Error('AMF desconocido: ' + tipo)
    }
  }
  const salida = []
  while (p < b.length) salida.push(valor())
  return salida
}

function escribirAMF (...valores) {
  const partes = []
  const escribir = (v) => {
    if (typeof v === 'number') { const b = Buffer.alloc(9); b.writeDoubleBE(v, 1); partes.push(b) } else if (typeof v === 'boolean') partes.push(Buffer.from([1, v ? 1 : 0]))
    else if (typeof v === 'string') { const s = Buffer.from(v); const h = Buffer.from([2, 0, 0]); h.writeUInt16BE(s.length, 1); partes.push(h, s) } else if (v === null || v === undefined) partes.push(Buffer.from([5]))
    else {
      partes.push(Buffer.from([3]))
      for (const [k, x] of Object.entries(v)) {
        const s = Buffer.from(k); const h = Buffer.alloc(2); h.writeUInt16BE(s.length); partes.push(h, s); escribir(x)
      }
      partes.push(Buffer.from([0, 0, 9]))
    }
  }
  valores.forEach(escribir)
  return Buffer.concat(partes)
}

/* ---------- Una conexión ---------- */

export class SesionRTMP {
  // buscarCanal(clave) devuelve el canal del dron al que pertenece la clave, o null
  constructor (socket, buscarCanal, log) {
    this.socket = socket
    this.buscarCanal = buscarCanal
    this.canal = null
    this.log = log
    this.buf = Buffer.alloc(0)
    this.fase = 0
    this.trozoEntrada = 128
    this.canales = new Map()
    this.recibido = 0
    this.confirmado = 0
    this.app = ''
    this.publicando = false
    this.cerrada = false

    socket.setNoDelay(true)
    socket.setTimeout(15_000, () => this.cerrar('sin datos'))
    socket.on('data', (d) => {
      try { this.datos(d) } catch (e) { this.cerrar('error de protocolo: ' + e.message) }
    })
    socket.on('error', () => this.cerrar('conexión cortada'))
    socket.on('close', () => this.cerrar('conexión cerrada'))
  }

  cerrar (motivo) {
    if (this.cerrada) return
    this.cerrada = true
    clearInterval(this.sonda)
    this.socket.destroy()
    if (this.publicando) {
      this.log(`${this.canal.nombre}: transmisión terminada (${motivo})`)
      this.canal.terminar(this)
    }
  }

  datos (d) {
    this.recibido += d.length
    this.ultimoDato = Date.now()
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d
    if (this.fase === 0) {
      if (this.buf.length < 1537) return
      if (this.buf[0] !== 3) throw new Error('no es RTMP')
      const c1 = this.buf.subarray(1, 1537)
      const s1 = Buffer.concat([Buffer.alloc(8), randomBytes(1528)])
      this.socket.write(Buffer.concat([Buffer.from([3]), s1, c1]))
      this.buf = this.buf.subarray(1537)
      this.fase = 1
    }
    if (this.fase === 1) {
      if (this.buf.length < 1536) return
      this.buf = this.buf.subarray(1536)
      this.fase = 2
    }
    while (!this.cerrada && this.trozo());
    if (this.recibido - this.confirmado > VENTANA / 2) {
      this.confirmado = this.recibido
      const b = Buffer.alloc(4); b.writeUInt32BE(this.recibido % 0x100000000)
      this.enviar(2, 3, 0, b)
    }
  }

  // Lee un trozo ("chunk"). Devuelve false si todavía no llega completo.
  trozo () {
    const b = this.buf
    if (b.length < 1) return false
    const fmt = b[0] >> 6
    let id = b[0] & 63
    let p = 1
    if (id === 0) { if (b.length < 2) return false; id = 64 + b[1]; p = 2 } else if (id === 1) { if (b.length < 3) return false; id = 64 + b[1] + b[2] * 256; p = 3 }
    const largoCab = [11, 7, 3, 0][fmt]
    if (b.length < p + largoCab) return false

    let c = this.canales.get(id)
    if (!c) {
      if (fmt === 3) throw new Error('trozo huérfano')
      if (this.canales.size > 64) throw new Error('demasiados canales')
      c = { ts: 0, delta: 0, largo: 0, tipo: 0, flujo: 0, ext: false, extValor: 0, cuerpo: null, leido: 0 }
      this.canales.set(id, c)
    }
    let { largo, tipo, flujo, ext } = c
    let campo = 0
    if (fmt <= 2) { campo = b.readUIntBE(p, 3); ext = campo === 0xffffff }
    if (fmt <= 1) { largo = b.readUIntBE(p + 3, 3); tipo = b[p + 6] }
    if (fmt === 0) flujo = b.readUInt32LE(p + 7)
    p += largoCab
    let extValor = c.extValor
    if (ext) {
      if (b.length < p + 4) return false
      const v = b.readUInt32BE(p)
      // Algunos emisores no repiten la marca extendida en los trozos de continuación
      if (fmt < 3 || v === c.extValor) { extValor = v; p += 4 }
    }
    if (largo > (this.publicando ? MAX_MENSAJE : MAX_MENSAJE_SIN_CLAVE)) throw new Error('mensaje demasiado grande')

    const nuevo = fmt < 3 || !c.cuerpo
    const pendiente = nuevo ? largo : largo - c.leido
    const n = Math.min(this.trozoEntrada, pendiente)
    if (b.length < p + n) return false

    if (nuevo) {
      const marca = ext ? extValor : campo
      if (fmt === 0) { c.ts = marca; c.delta = 0 } else {
        if (fmt < 3) c.delta = marca
        c.ts = (c.ts + c.delta) >>> 0
      }
      c.cuerpo = Buffer.allocUnsafe(largo)
      c.leido = 0
    }
    Object.assign(c, { largo, tipo, flujo, ext, extValor })
    b.copy(c.cuerpo, c.leido, p, p + n)
    c.leido += n
    this.buf = b.subarray(p + n)
    if (c.leido >= c.largo) {
      const cuerpo = c.cuerpo
      c.cuerpo = null
      this.mensaje(c.tipo, c.ts, cuerpo)
    }
    return true
  }

  mensaje (tipo, ts, m) {
    switch (tipo) {
      case 1: this.trozoEntrada = Math.max(1, Math.min(m.readUInt32BE(0) & 0x7fffffff, 0xffffff)); break
      case 4: if (this.publicando && m.length >= 6 && m.readUInt16BE(0) === 7 && m.readUInt32BE(2) === this.eco) { this.canal.vuelta(performance.now() - this.ecoEn); this.eco = null } break
      case 9: if (this.publicando && m.length > 5) this.canal.video(this, ts, m); break
      case 20: this.comando(m); break
      case 17: this.comando(m.subarray(1)); break
      // El audio (8) se descarta a propósito: no se transmite lo que se hable junto al control.
    }
  }

  comando (m) {
    const [nombre, trans, obj, ...resto] = leerAMF(m)
    switch (nombre) {
      case 'connect': {
        this.app = String((obj && obj.app) || '')
        const v = Buffer.alloc(4); v.writeUInt32BE(VENTANA)
        this.enviar(2, 5, 0, v)
        this.enviar(2, 6, 0, Buffer.concat([v, Buffer.from([2])]))
        const t = Buffer.alloc(4); t.writeUInt32BE(TROZO_SALIDA)
        this.enviar(2, 1, 0, t)
        this.trozoSalida = TROZO_SALIDA
        this.enviar(3, 20, 0, escribirAMF('_result', trans,
          { fmsVer: 'FMS/3,0,1,123', capabilities: 31 },
          { level: 'status', code: 'NetConnection.Connect.Success', description: 'Conectado', objectEncoding: 0 }))
        break
      }
      case 'createStream': this.enviar(3, 20, 0, escribirAMF('_result', trans, null, 1)); break
      case 'releaseStream': case 'FCPublish': this.enviar(3, 20, 0, escribirAMF('_result', trans, null, undefined)); break
      case 'publish': this.publicar(String(resto[0] || '')); break
      case 'play': this.cerrar('intento de reproducir por RTMP'); break
      case 'FCUnpublish': case 'deleteStream': case 'closeStream': this.cerrar('el control detuvo la transmisión'); break
    }
  }

  publicar (nombre) {
    // Pilot 2 puede repartir la dirección entre "app" y "nombre" de distintas formas: vale el último tramo.
    const ultimo = `${this.app}/${nombre}`.split('?')[0].split('/').filter(Boolean).pop() || ''
    this.canal = this.publicando ? null : this.buscarCanal(ultimo)
    if (!this.canal) {
      this.log('Transmisión rechazada: clave incorrecta desde ' + this.socket.remoteAddress)
      this.estado('error', 'NetStream.Publish.BadName', 'Clave incorrecta')
      this.publicando = false
      setTimeout(() => this.cerrar('clave incorrecta'), 300)
      return
    }
    this.publicando = true
    this.socket.setTimeout(12_000)
    this.canal.iniciar(this)
    this.estado('status', 'NetStream.Publish.Start', 'Transmitiendo')
    this.log(`${this.canal.nombre}: transmisión iniciada`)
    let n = 0
    this.sonda = setInterval(() => {
      // Al preguntar, Node reinicia su propia espera: por eso el silencio del control se vigila aquí
      if (Date.now() - this.ultimoDato > 12_000) return this.cerrar('sin datos')
      if (n < 3 || n % 12 === 0) this.preguntar()
      n++
    }, 1000)
  }

  // Pregunta estándar de RTMP ("ping"): el control la responde solo y así se conoce la demora de su red
  preguntar () {
    this.ecoEn = performance.now(); this.eco = Math.floor(this.ecoEn) % 0x7fffffff
    const b = Buffer.alloc(6); b.writeUInt16BE(6); b.writeUInt32BE(this.eco, 2)
    this.enviar(2, 4, 0, b)
  }

  estado (level, code, description) {
    this.enviar(5, 20, 1, escribirAMF('onStatus', 0, null, { level, code, description }))
  }

  enviar (canal, tipo, flujo, cuerpo) {
    if (this.cerrada) return
    const cab = Buffer.alloc(12)
    cab[0] = canal
    cab.writeUIntBE(cuerpo.length, 4, 3)
    cab[7] = tipo
    cab.writeUInt32LE(flujo, 8)
    const max = this.trozoSalida || 128
    const partes = [cab]
    for (let i = 0; i < cuerpo.length; i += max) {
      if (i) partes.push(Buffer.from([0xc0 | canal]))
      partes.push(cuerpo.subarray(i, i + max))
    }
    this.socket.write(Buffer.concat(partes))
  }
}
