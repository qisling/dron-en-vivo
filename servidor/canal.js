// Canal de video: recibe H.264 desde RTMP y lo reparte a cada visor como FLV sobre WebSocket.
import { EventEmitter } from 'node:events'

const CABECERA_FLV = Buffer.from([0x46, 0x4c, 0x56, 1, 1, 0, 0, 0, 9, 0, 0, 0, 0])
const MAX_COLA = 3 * 1024 * 1024 // un visor lento no debe frenar a los demás
const MAX_GRUPO = 12 * 1024 * 1024

function etiqueta (ts, datos) {
  const b = Buffer.allocUnsafe(11 + datos.length + 4)
  b[0] = 9
  b.writeUIntBE(datos.length, 1, 3)
  b.writeUIntBE(ts & 0xffffff, 4, 3)
  b[7] = (ts >>> 24) & 0xff
  b.writeUIntBE(0, 8, 3)
  datos.copy(b, 11)
  b.writeUInt32BE(11 + datos.length, 11 + datos.length)
  return b
}

export class Canal extends EventEmitter {
  constructor (dron) {
    super()
    this.dron = dron
    this.emisor = null
    this.sesion = 0
    this.aviso = null
    this.visores = new Set()
    this.base = this.medida = this.red = null
    this.limpiar()
  }

  limpiar () {
    this.config = null
    this.grupo = []
    this.grupoPeso = 0
  }

  get nombre () { return this.dron.nombre }

  // Hay imagen que mostrar (no basta con que el control esté conectado)
  get enVivo () { return Boolean(this.emisor && this.config) }

  estado () { return { dron: this.dron.id, envivo: this.enVivo, sesion: this.sesion, aviso: this.aviso } }

  // Reloj del video: a qué hora de este servidor corresponde la marca de tiempo 0 del dron.
  // "base" es la llegada más rápida vista hasta ahora; sube muy de a poco para absorber relojes que
  // no marchan iguales, pero no tan rápido como para esconder una conexión que se va atrasando.
  marcar (ts) {
    const ahora = performance.now(); const o = ahora - ts
    if (this.base === null || ts < this.ultima.ts - 1000) { this.base = this.llegada = o; this.medida = null }
    else this.base = Math.min(o, this.base + (ahora - this.ultima.en) * 0.0015)
    this.llegada += (o - this.llegada) * 0.03
    this.ultima = { ts, en: ahora }
  }

  // Ida y vuelta hasta el control: permite corregir una medición hecha en otra conexión
  vuelta (ms) { if (this.red === null || ms < this.red) this.red = ms }

  // Hora en que la cámara captó la marca 0. Sin medición, solo se sabe cuándo llegó aquí.
  get origen () {
    if (!this.enVivo || this.base === null) return null
    if (this.medida !== null) return this.base - this.medida // medido en esta misma transmisión
    const r = this.dron.retraso
    if (!r) return this.base
    return this.base - Math.max(0, r.ms + (r.red !== null && this.red !== null ? this.red - r.red : 0))
  }

  // Guarda una medición. Devuelve lo que ahora mismo demora el tramo del dron hasta aquí, o null si no es creíble.
  medir (origen) {
    if (!this.enVivo || this.base === null || typeof origen !== 'number') return null
    const ms = this.base - origen
    if (!(ms > -300 && ms < 15000)) return null
    this.medida = Math.max(0, ms)
    this.emit('medido', { ms: Math.round(this.medida), red: this.red === null ? null : Math.round(this.red), en: Date.now() })
    return Math.round(Math.max(0, this.llegada - origen))
  }

  apagar (motivo) { if (this.emisor) this.emisor.cerrar(motivo) }

  iniciar (emisor) {
    // Si el control se reconecta tras un corte, la conexión nueva reemplaza a la antigua
    const anterior = this.emisor
    this.emisor = emisor
    this.aviso = null
    this.base = this.medida = this.red = null
    this.limpiar()
    if (anterior && anterior !== emisor) anterior.cerrar('reemplazada por una conexión nueva')
    this.cortarVisores()
    this.emit('cambio')
  }

  terminar (emisor) {
    if (this.emisor !== emisor) return
    this.emisor = null
    this.limpiar()
    this.cortarVisores()
    this.emit('cambio')
  }

  cortarVisores () {
    for (const v of this.visores) v.ws.close(4000, 'fin')
    this.visores.clear()
  }

  video (emisor, ts, m) {
    if (emisor !== this.emisor) return
    const codec = m[0] & 0x0f
    if ((m[0] & 0x80) || codec !== 7) {
      if (!this.aviso) {
        this.aviso = 'El control está enviando video que no es H.264. Cambie la codificación a H.264 en Pilot 2.'
        this.emit('cambio')
      }
      return
    }
    const clave = (m[0] >> 4) === 1
    if (m[1] === 0) { // configuración del decodificador
      if (this.config && this.config.equals(m)) return
      // Cambió la imagen (por ejemplo, de zoom a térmica): los visores deben reiniciar el reproductor
      this.limpiar()
      this.base = this.medida = null
      this.config = Buffer.from(m)
      this.sesion++
      this.cortarVisores()
      this.emit('cambio')
      return
    }
    if (m[1] !== 1 || !this.config) return

    this.marcar(ts)
    const t = etiqueta(ts, m)
    if (clave) { this.grupo = []; this.grupoPeso = 0 }
    if (clave || this.grupo.length) {
      this.grupo.push(t)
      this.grupoPeso += t.length
      if (this.grupoPeso > MAX_GRUPO) { this.grupo = []; this.grupoPeso = 0 }
    }
    for (const v of this.visores) {
      if (v.ws.readyState !== 1) continue
      if (v.esperaClave && !clave) continue
      if (v.ws.bufferedAmount > MAX_COLA) { v.esperaClave = true; continue }
      v.esperaClave = false
      if (v.alEmpezar) { v.alEmpezar(ts); v.alEmpezar = null }
      v.ws.send(t)
    }
  }

  // alEmpezar recibe la marca de tiempo de la primera imagen enviada: para el reproductor, esa es la hora 0
  agregarVisor (ws, alEmpezar) {
    if (!this.enVivo) { ws.close(4001, 'sin video'); return }
    const primera = this.grupo.length ? this.grupo[0].readUIntBE(4, 3) + this.grupo[0][7] * 0x1000000 : 0
    const v = { ws, esperaClave: this.grupo.length === 0, alEmpezar: this.grupo.length ? null : alEmpezar }
    if (!v.alEmpezar) alEmpezar(primera)
    ws.send(CABECERA_FLV)
    ws.send(etiqueta(primera, this.config))
    for (const t of this.grupo) ws.send(t)
    this.visores.add(v)
    ws.on('close', () => this.visores.delete(v))
    ws.on('error', () => this.visores.delete(v))
  }
}
