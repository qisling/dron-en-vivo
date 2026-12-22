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

  apagar (motivo) { if (this.emisor) this.emisor.cerrar(motivo) }

  iniciar (emisor) {
    // Si el control se reconecta tras un corte, la conexión nueva reemplaza a la antigua
    const anterior = this.emisor
    this.emisor = emisor
    this.aviso = null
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
      this.config = Buffer.from(m)
      this.sesion++
      this.cortarVisores()
      this.emit('cambio')
      return
    }
    if (m[1] !== 1 || !this.config) return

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
      v.ws.send(t)
    }
  }

  agregarVisor (ws) {
    if (!this.enVivo) { ws.close(4001, 'sin video'); return }
    const v = { ws, esperaClave: this.grupo.length === 0 }
    ws.send(CABECERA_FLV)
    ws.send(etiqueta(this.grupo.length ? this.grupo[0].readUIntBE(4, 3) + this.grupo[0][7] * 0x1000000 : 0, this.config))
    for (const t of this.grupo) ws.send(t)
    this.visores.add(v)
    ws.on('close', () => this.visores.delete(v))
    ws.on('error', () => this.visores.delete(v))
  }
}
