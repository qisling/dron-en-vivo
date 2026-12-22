// Todo lo que hay que recordar: ajustes, drones y links. Se guarda en archivos dentro de la carpeta de datos.
import { createHash, createHmac, randomBytes, randomInt, scryptSync, timingSafeEqual } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const MES = 30 * 24 * 3600_000
const MAX_DRONES = 12
const huella = (s) => createHash('sha256').update(String(s)).digest()
export const igual = (a, b) => timingSafeEqual(huella(a), huella(b))
const cifras = (n) => Array.from({ length: n }, () => randomInt(10)).join('')

export class Almacen {
  constructor (carpeta) {
    this.carpeta = carpeta
    mkdirSync(carpeta, { recursive: true, mode: 0o700 })
    this.ajustes = this.leer('ajustes', null) || { secreto: randomBytes(32).toString('hex'), clave: null, version: 1, nombre: 'Triles', dji: { appId: '', appKey: '', licencia: '' } }
    this.drones = this.leer('drones', null)
    this.links = this.leer('links', [])
    if (!this.drones) { this.drones = []; this.agregarDron('Matrice 350') }
    this.guardar('ajustes')
  }

  leer (nombre, porDefecto) {
    let texto
    try { texto = readFileSync(path.join(this.carpeta, nombre + '.json'), 'utf8') } catch (e) {
      if (e.code === 'ENOENT') return porDefecto
      throw e
    }
    return JSON.parse(texto) // si el archivo está dañado, mejor detenerse que empezar de cero y perder las claves
  }

  guardar (nombre) {
    const archivo = path.join(this.carpeta, nombre + '.json')
    writeFileSync(archivo + '.tmp', JSON.stringify(this[nombre], null, 1), { mode: 0o600 })
    renameSync(archivo + '.tmp', archivo)
  }

  /* ---------- Clave del panel ---------- */

  get sinClave () { return !this.ajustes.clave }
  ponerClave (clave) {
    const sal = randomBytes(16)
    this.ajustes.clave = { sal: sal.toString('hex'), hash: scryptSync(String(clave), sal, 32).toString('hex') }
    this.ajustes.version++ // cierra las demás sesiones abiertas
    this.guardar('ajustes')
  }

  claveCorrecta (clave) {
    const c = this.ajustes.clave
    return Boolean(c) && timingSafeEqual(scryptSync(String(clave), Buffer.from(c.sal, 'hex'), 32), Buffer.from(c.hash, 'hex'))
  }

  /* ---------- Fichas firmadas ---------- */

  mac (s) { return createHmac('sha256', this.ajustes.secreto).update(s).digest('base64url') }
  firmar (tipo, datos) {
    const cuerpo = Buffer.from(JSON.stringify(datos)).toString('base64url')
    return `${cuerpo}.${this.mac(tipo + '.' + cuerpo)}`
  }

  abrir (tipo, ficha) {
    if (typeof ficha !== 'string' || ficha.length > 600) return null
    const [cuerpo, firma] = ficha.split('.')
    if (!cuerpo || !firma) return null
    const a = Buffer.from(firma); const b = Buffer.from(this.mac(tipo + '.' + cuerpo))
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null
    try {
      const d = JSON.parse(Buffer.from(cuerpo, 'base64url').toString())
      return typeof d.e === 'number' && d.e > Date.now() ? d : null
    } catch { return null }
  }

  /* ---------- Drones ---------- */

  dron (id) { return this.drones.find((d) => d.id === id) || null }
  clavesNuevas () {
    let piloto
    do { piloto = cifras(10) } while (this.drones.some((d) => d.clavePiloto === piloto))
    return { claveVideo: randomBytes(16).toString('hex'), clavePiloto: piloto, usuarioDatos: 'dron' + randomBytes(5).toString('hex'), claveDatos: randomBytes(16).toString('hex') }
  }

  agregarDron (nombre) {
    if (this.drones.length >= MAX_DRONES) return null
    const d = { id: randomBytes(5).toString('hex'), nombre, creado: Date.now(), ...this.clavesNuevas() }
    this.drones.push(d)
    this.guardar('drones')
    return d
  }

  cambiarDron (d, cambios) { Object.assign(d, cambios); this.guardar('drones') }
  quitarDron (id) { this.drones = this.drones.filter((d) => d.id !== id); this.guardar('drones') }
  dronPorVideo (clave) { return this.drones.filter((d) => igual(d.claveVideo, clave))[0] || null }
  dronPorPiloto (clave) { return this.drones.filter((d) => igual(d.clavePiloto, clave))[0] || null }
  dronPorDatos (usuario, clave) { return this.drones.filter((d) => igual(d.usuarioDatos, usuario) && igual(d.claveDatos, clave))[0] || null }

  /* ---------- Links ---------- */

  // drones: null = todos, incluidos los que se agreguen después; o una lista de identificadores
  // mide: con ese link se puede guardar la medición del retraso
  crearLink ({ etiqueta, minutos, datos, drones, mide }) {
    const x = { id: randomBytes(6).toString('hex'), etiqueta, datos, drones, vence: Date.now() + minutos * 60_000, anulado: false, ...(mide ? { mide } : {}) }
    this.links.unshift(x)
    this.links = this.links.filter((y) => y.vence > Date.now() - MES).slice(0, 500)
    this.guardar('links')
    return x
  }

  anularLink (id) {
    const x = this.links.find((y) => y.id === id)
    if (x) { x.anulado = true; this.guardar('links') }
    return x || null
  }

  fichaLink (x) { return this.firmar('ver', { i: x.id, e: x.vence }) }
  validarLink (ficha) {
    const d = this.abrir('ver', ficha)
    const x = d && this.links.find((y) => y.id === d.i)
    return x && !x.anulado && x.vence > Date.now() ? x : null
  }

  dronesDe (link) { return this.drones.filter((d) => !link.drones || link.drones.includes(d.id)) }
}
