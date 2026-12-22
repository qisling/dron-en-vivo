// Nombres de calles: qué calle hay en un punto y entre cuáles está.
// Usa los mapas vectoriales de OpenStreetMap (gratis, sin cuenta). Se pide el cuadro de unos 2 km donde
// está el dron, nunca su posición exacta, y se guarda en la carpeta de datos para no pedirlo de nuevo.
import { mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import path from 'node:path'
import { VectorTile } from '@mapbox/vector-tile'
import { PbfReader } from 'pbf'

const Z = 14
const N = 2 ** Z
const VIGENCIA = 30 * 24 * 3600_000
const MAX_ARCHIVOS = 400
const LEJOS = 150 // a más metros que esto no se nombra ninguna calle
const CRUCE = 250 // hasta dónde se buscan las calles que la cruzan
const FUENTE = 'https://vector.openstreetmap.org/shortbread_v1/{z}/{x}/{y}.mvt'

const aX = (lon) => (lon + 180) / 360 * N
const aY = (lat) => (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * N

// Lee un cuadro del mapa y deja, por calle, sus líneas en coordenadas del mosaico
export function leerCuadro (datos, x, y) {
  const capa = new VectorTile(new PbfReader(datos[0] === 0x1f && datos[1] === 0x8b ? gunzipSync(datos) : datos)).layers.street_labels
  const calles = []
  for (let i = 0; capa && i < capa.length; i++) {
    const f = capa.feature(i)
    if (f.type !== 2) continue
    const ref = String(f.properties.ref || '').split('\n')[0]
    const nombre = String(f.properties.name || (ref && (/^\d/.test(ref) ? 'Ruta ' + ref : ref))).slice(0, 80)
    if (!nombre) continue
    for (const l of f.loadGeometry()) calles.push({ nombre, linea: l.map((p) => [x + p.x / f.extent, y + p.y / f.extent]) })
  }
  return calles
}

const cerca = (p, a, b) => { // punto del tramo a-b más cercano a p
  const dx = b[0] - a[0]; const dy = b[1] - a[1]; const l = dx * dx + dy * dy
  const t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0
  const q = [a[0] + t * dx, a[1] + t * dy]
  return { q, d: Math.hypot(p[0] - q[0], p[1] - q[1]) }
}
function cruce (a, b, c, d) { // dónde se cortan dos tramos, o dónde uno termina junto al otro
  for (const k of [0, 1]) if (Math.min(a[k], b[k]) - 6 > Math.max(c[k], d[k]) || Math.max(a[k], b[k]) + 6 < Math.min(c[k], d[k])) return null
  const r = [b[0] - a[0], b[1] - a[1]]; const s = [d[0] - c[0], d[1] - c[1]]; const k = r[0] * s[1] - r[1] * s[0]
  if (k) {
    const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / k; const u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / k
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return [a[0] + t * r[0], a[1] + t * r[1]]
  }
  for (const [p, m, n] of [[c, a, b], [d, a, b], [a, c, d], [b, c, d]]) if (cerca(p, m, n).d < 6) return p
  return null
}

// Devuelve { nombre, metros } o null. "nombre" es, por ejemplo, "Barros Arana, entre Tucapel y Castellón"
// Con el rumbo de quien se mueve, agrega "proxima": la calle que viene, si va por esta misma calle
export function identificar (calles, lat, lon, rumbo = null) {
  const x0 = aX(lon); const y0 = aY(lat); const m = 40075016.686 * Math.cos(lat * Math.PI / 180) / N // metros por cuadro
  const tramos = []
  for (const { nombre, linea } of calles) {
    for (let i = 1; i < linea.length; i++) {
      const a = [(linea[i - 1][0] - x0) * m, (y0 - linea[i - 1][1]) * m]; const b = [(linea[i][0] - x0) * m, (y0 - linea[i][1]) * m]
      const { q, d } = cerca([0, 0], a, b)
      if (d < LEJOS + CRUCE) tramos.push({ nombre, a, b, q, d })
    }
  }
  const mejor = tramos.reduce((x, t) => !x || t.d < x.d ? t : x, null)
  if (!mejor || mejor.d > LEJOS) return null
  const { q, nombre } = mejor
  const largo = Math.hypot(mejor.b[0] - mejor.a[0], mejor.b[1] - mejor.a[1]) || 1
  const u = [(mejor.b[0] - mejor.a[0]) / largo, (mejor.b[1] - mejor.a[1]) / largo]
  const lados = [null, null]
  const propios = tramos.filter((t) => t.nombre === nombre); const otros = tramos.filter((t) => t.nombre !== nombre)
  for (const p of propios) {
    for (const o of otros) {
      const c = cruce(p.a, p.b, o.a, o.b)
      if (!c) continue
      const v = [c[0] - q[0], c[1] - q[1]]; const d = Math.hypot(...v); const lado = v[0] * u[0] + v[1] * u[1] >= 0 ? 1 : 0
      if (d <= CRUCE && (!lados[lado] || d < lados[lado].d)) lados[lado] = { nombre: o.nombre, d }
    }
  }
  const [c1, c2] = lados.filter(Boolean).sort((a, b) => a.d - b.d)
  let texto = nombre
  if (c1 && c1.d <= 20) texto += (/^h?i(?!e)/i.test(c1.nombre) ? ' con ' : ' y ') + c1.nombre
  else if (c1 && c2 && c1.nombre !== c2.nombre) texto += `, entre ${lados[0].nombre} y ${lados[1].nombre}` // siempre en el mismo orden, para que no salte al avanzar
  else if (c1) texto += ', cerca de ' + c1.nombre
  const r = { nombre: texto, metros: mejor.d > 30 ? Math.round(mejor.d / 10) * 10 : 0 }
  if (rumbo !== null && mejor.d <= 30) {
    const g = rumbo * Math.PI / 180; const avance = Math.sin(g) * u[0] + Math.cos(g) * u[1]
    const l = Math.abs(avance) > 0.7 && lados[avance > 0 ? 1 : 0]
    if (l && l.d > 12) r.proxima = { nombre: l.nombre, metros: Math.round(l.d / 10) * 10 }
  }
  return r
}

export class Calles {
  constructor ({ carpeta, fuente, log }) {
    this.fuente = fuente === 'no' ? null : fuente || FUENTE
    this.carpeta = path.join(carpeta, 'calles')
    this.log = log
    this.cuadros = new Map() // "x-y" -> { calles, espera }
    if (!this.fuente) return
    mkdirSync(this.carpeta, { recursive: true, mode: 0o700 })
    const viejos = readdirSync(this.carpeta).map((a) => { const r = path.join(this.carpeta, a); return { r, t: statSync(r).mtimeMs } }).sort((a, b) => b.t - a.t).slice(MAX_ARCHIVOS)
    for (const { r } of viejos) rmSync(r, { force: true })
  }

  // Calle en un punto. Si el mapa de esa zona aún no llega, devuelve null y lo pide.
  de (punto, rumbo = null) {
    if (!this.fuente || !punto) return null
    const [lat, lon] = punto
    if (Math.abs(lat) > 80) return null
    const x = aX(lon); const y = aY(lat); const borde = (LEJOS + CRUCE) / (40075016.686 * Math.cos(lat * Math.PI / 180) / N)
    const juntas = []
    let propio = false
    for (let i = Math.floor(x - borde); i <= Math.floor(x + borde); i++) {
      for (let j = Math.floor(y - borde); j <= Math.floor(y + borde); j++) {
        const c = this.cuadro((i + N) % N, j)
        if (!c) continue
        juntas.push(...c)
        if (i === Math.floor(x) && j === Math.floor(y)) propio = true
      }
    }
    return propio ? identificar(juntas, lat, lon, rumbo) : null
  }

  cuadro (x, y) {
    const k = `${x}-${y}`
    let c = this.cuadros.get(k)
    if (!c) {
      if (this.cuadros.size > 60) this.cuadros.delete(this.cuadros.keys().next().value)
      this.cuadros.set(k, c = { calles: null, espera: 0 })
    }
    if (Date.now() > c.espera) { c.espera = Date.now() + 60_000; this.traer(c, x, y).catch((e) => this.fallo(e)) }
    return c.calles
  }

  fallo (e) {
    if (!this.avisado) this.log('No se pudieron obtener los nombres de calles: ' + e.message)
    this.avisado = true
  }

  async traer (c, x, y) {
    const archivo = path.join(this.carpeta, `${Z}-${x}-${y}.mvt`)
    if (!c.calles) {
      try {
        c.calles = leerCuadro(await readFile(archivo), x, y)
        const edad = Date.now() - statSync(archivo).mtimeMs
        if (edad < VIGENCIA) { c.espera = Date.now() + VIGENCIA - edad; return }
      } catch { /* no está guardado, o quedó a medias: se pide */ }
    }
    const r = await fetch(this.fuente.replace('{z}', Z).replace('{x}', x).replace('{y}', y), {
      headers: { 'User-Agent': 'Triles/1.0 (+https://github.com/qisling/dron-en-vivo)' }, signal: AbortSignal.timeout(20_000)
    })
    if (!r.ok && r.status !== 404) throw new Error('el mapa respondió ' + r.status)
    const datos = r.ok ? Buffer.from(await r.arrayBuffer()) : Buffer.alloc(0)
    c.calles = leerCuadro(datos, x, y)
    c.espera = Date.now() + VIGENCIA
    this.avisado = false
    await writeFile(archivo, datos, { mode: 0o600 })
  }
}
