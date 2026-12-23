import http from 'node:http'
import net from 'node:net'
import { chownSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'
import { Almacen, igual } from './almacen.js'
import { Canal } from './canal.js'
import { SesionRTMP } from './rtmp.js'
import { crearTelemetria } from './telemetria.js'
import { Calles } from './calles.js'
import { Seguimiento } from './seguimiento.js'
import { Mirada } from './mirada.js'
import { entorno } from './entorno.js'

const env = process.env
const CARPETA = env.CARPETA_DATOS || '/datos'
const PUERTO_WEB = Number(env.PORT || 8080)
const PUERTO_CONTROL = Number(env.PUERTO_CONTROL || 1935)
const SIN_HTTPS = env.SIN_HTTPS === 'si' // solo cuando corre en un computador propio
const log = (t) => console.log(new Date().toISOString() + ' ' + t)

// Si arranca como administrador, deja la carpeta lista y sigue con un usuario sin privilegios
if (process.getuid && process.getuid() === 0 && env.USUARIO) {
  const id = Number(env.USUARIO)
  mkdirSync(CARPETA, { recursive: true })
  chownSync(CARPETA, id, id)
  for (const a of readdirSync(CARPETA)) if (a.endsWith('.json')) chownSync(path.join(CARPETA, a), id, id)
  process.setgroups([]); process.setgid(id); process.setuid(id)
}

const almacen = new Almacen(CARPETA)
const codigoInicial = env.CODIGO_INSTALACION || randomBytes(5).toString('hex')
if (almacen.sinClave && !env.CODIGO_INSTALACION) log('Código de instalación: ' + codigoInicial)

/* ---------- Un canal de video por dron ---------- */

const espectadores = new Set() // { ws, link, videos:Set }
const boletos = new Map() // boleto de un solo uso -> { e: espectador, dron }
const canales = new Map()
const ve = (e, id) => !e.link.drones || e.link.drones.includes(id)

function abrirCanal (dron) {
  const c = new Canal(dron)
  canales.set(dron.id, c)
  c.on('cambio', () => { for (const e of espectadores) if (ve(e, dron.id)) enviar(e.ws, { tipo: 'estado', ...c.estado() }) })
  c.on('medido', (retraso) => { almacen.cambiarDron(dron, { retraso }); log(`${dron.nombre}: retraso medido, ${retraso.ms} ms hasta el servidor`) })
}
almacen.drones.forEach(abrirCanal)
const telemetria = await crearTelemetria({ buscarDron: (u, k) => almacen.dronPorDatos(u, k), log })
const calles = new Calles({ carpeta: CARPETA, fuente: env.CALLES_URL, log })
const seguimientos = new Map() // id del dron -> recorrido del punto que marca su láser
const miradas = new Map() // id del dron -> a qué punto del suelo mira su cámara

// Agrega a los datos de vuelo lo que se deduce de ellos: calles, rumbo del objetivo y último punto visto
function ampliar (id, d) {
  if (!d) return d
  const s = seguimientos.get(id); const mov = d.objetivo && s ? s.movimiento : null
  const perdido = !d.objetivo && s ? s.perdido() : null
  if (!miradas.has(id)) miradas.set(id, new Mirada())
  const mira = miradas.get(id).calcular(d)
  return {
    ...d, calle: calles.de(d.dron), mira, mov, seguido: Boolean(s && s.semovio),
    calleObjetivo: calles.de(mira && mira.p, mov && mov.vel ? mov.rumbo : null),
    perdido: perdido && { ...perdido, calle: calles.de(perdido.p) }
  }
}

const listaPara = (link) => almacen.dronesDe(link).map((d) => ({ id: d.id, nombre: d.nombre }))
function avisarLista () {
  for (const e of espectadores) enviar(e.ws, { tipo: 'drones', drones: listaPara(e.link) })
}

/* ---------- Puerto del control: video (RTMP) y datos (MQTT) por la misma puerta ---------- */

const buscarCanal = (clave) => { const d = almacen.dronPorVideo(clave); return d ? canales.get(d.id) : null }
const control = net.createServer((socket) => {
  const cortar = () => socket.destroy()
  socket.on('error', cortar)
  socket.setTimeout(10_000)
  socket.on('timeout', cortar)
  socket.once('data', (d) => {
    socket.pause()
    socket.setTimeout(0)
    socket.removeListener('timeout', cortar)
    if (d[0] !== 3 && d[0] !== 0x10) return cortar()
    socket.unshift(d)
    if (d[0] === 3) new SesionRTMP(socket, buscarCanal, log) // eslint-disable-line no-new
    else telemetria.atender(socket)
    socket.resume()
  })
})
control.maxConnections = 60

/* ---------- Páginas ---------- */

const raiz = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const leer = (...p) => readFileSync(path.join(raiz, ...p))
const SVG = 'image/svg+xml'; const PNG = 'image/png'
const HTML = 'text/html; charset=utf-8'; const JS = 'text/javascript; charset=utf-8'; const CSS = 'text/css; charset=utf-8'
const archivos = {
  '/ver': [HTML, leer('publico', 'ver.html')],
  '/panel': [HTML, leer('publico', 'panel.html')],
  '/piloto': [HTML, leer('publico', 'piloto.html')],
  '/retraso': [HTML, leer('publico', 'retraso.html')],
  '/retraso.js': [JS, leer('publico', 'retraso.js')],
  '/ver.js': [JS, leer('publico', 'ver.js')],
  '/panel.js': [JS, leer('publico', 'panel.js')],
  '/piloto.js': [JS, leer('publico', 'piloto.js')],
  '/estilo.css': [CSS, leer('publico', 'estilo.css')],
  '/icono.svg': [SVG, leer('publico', 'icono.svg')],
  '/icono-180.png': [PNG, leer('publico', 'icono-180.png')],
  '/icono-512.png': [PNG, leer('publico', 'icono-512.png')],
  ...Object.fromEntries(['barlow-400', 'barlow-500', 'barlow-600', 'barlow-700', 'b612-400', 'b612-700'].map((f) => [`/fuentes/${f}.woff2`, ['font/woff2', leer('publico', 'fuentes', f + '.woff2')]])),
  '/lib/mpegts.js': [JS, leer('node_modules', 'mpegts.js', 'dist', 'mpegts.js')],
  '/lib/leaflet.js': [JS, leer('node_modules', 'leaflet', 'dist', 'leaflet.js')],
  '/lib/leaflet.css': [CSS, leer('node_modules', 'leaflet', 'dist', 'leaflet.css')]
}
const seguridad = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://tile.openstreetmap.org; font-src 'self'; " +
    "connect-src 'self' ws: wss:; media-src 'self' blob:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  // El mapa exige saber qué sitio lo pide; el link secreto va tras el # y nunca se envía
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
  'Cache-Control': 'no-store'
}

/* ---------- API ---------- */

// En un computador propio, solo se le cree al túnel, que siempre llega desde el mismo equipo
const deTunel = (req) => !entorno.local || /^(::1|::ffff:127\.|127\.)/.test(req.socket.remoteAddress || '')
const ipDe = (req) => (deTunel(req) && String(req.headers['x-forwarded-for'] || '').split(',').pop().trim()) || req.socket.remoteAddress
const fallos = new Map()
function bloqueada (ip) {
  const f = fallos.get(ip)
  if (f && f.hasta < Date.now()) { fallos.delete(ip); return false }
  return Boolean(f && f.n >= 8)
}
function fallo (ip) {
  if (fallos.size > 5000) fallos.clear()
  const f = fallos.get(ip) || { n: 0 }
  fallos.set(ip, { n: f.n + 1, hasta: Date.now() + 15 * 60_000 })
}
class Rechazo extends Error { constructor (codigo, texto, extra) { super(texto); this.codigo = codigo; this.extra = extra } }

function json (res, codigo, datos, extra = {}) {
  res.writeHead(codigo, { ...seguridad, 'Content-Type': 'application/json; charset=utf-8', ...extra })
  res.end(JSON.stringify(datos))
}
function cuerpo (req) {
  return new Promise((resolve, reject) => {
    let s = ''
    req.on('data', (d) => { s += d; if (s.length > 8192) { reject(new SyntaxError('muy largo')); req.destroy() } })
    req.on('end', () => { try { const o = JSON.parse(s || '{}'); resolve(o && typeof o === 'object' ? o : {}) } catch (e) { reject(e) } })
    req.on('error', reject)
  })
}
const cifrada = (req) => !SIN_HTTPS || req.headers['x-forwarded-proto'] === 'https'
const galleta = (req, valor, segundos) => `panel=${valor}; Path=/api/panel; HttpOnly; SameSite=Strict; Max-Age=${segundos}${cifrada(req) ? '; Secure' : ''}`
const abrirSesion = (req) => ({ 'Set-Cookie': galleta(req, almacen.firmar('panel', { e: Date.now() + 12 * 3600_000, v: almacen.ajustes.version }), 12 * 3600) })
function conSesion (req) {
  const m = /(?:^|;\s*)panel=([^;]+)/.exec(req.headers.cookie || '')
  const s = m && almacen.abrir('panel', m[1])
  return Boolean(s && s.v === almacen.ajustes.version)
}
const texto = (v, max) => String(v === undefined || v === null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) // eslint-disable-line no-control-regex
const cadenaLarga = (v) => String(v === undefined || v === null ? '' : v)
const cadena = (v) => String(v === undefined || v === null ? '' : v).slice(0, 200)
const claveValida = (v) => { if (typeof v !== 'string' || v.length < 10 || v.length > 200) throw new Rechazo(400, 'La clave debe tener al menos 10 caracteres'); return v }

const verLink = (x) => ({
  id: x.id, etiqueta: x.etiqueta, datos: x.datos, vence: x.vence, anulado: x.anulado,
  drones: x.drones ? almacen.dronesDe(x).map((d) => d.nombre) : null,
  mirando: [...espectadores].filter((e) => e.link.id === x.id).length,
  ficha: !x.anulado && x.vence > Date.now() ? almacen.fichaLink(x) : null
})
const verDron = (d) => ({ ...canales.get(d.id).estado(), id: d.id, nombre: d.nombre, claveVideo: d.claveVideo, clavePiloto: d.clavePiloto, retraso: d.retraso || null, datos: Boolean(telemetria.de(d.id)) })

// Pilot 2 rechaza la licencia si le falta o sobra una letra, y no explica por qué: mejor avisarlo al guardarla
function reparoLicencia ({ appId, appKey, licencia }) {
  if (!appId || !appKey || !licencia) return null
  if (!/^\d{4,12}$/.test(appId)) return 'El App ID debería ser solo números.'
  if (!/^[0-9a-f]+$/i.test(appKey)) return 'El App Key debería tener solo números y letras de la a a la f.'
  if (appKey.length !== 32) return `El App Key tiene ${appKey.length} caracteres y lo normal son 32.`
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(licencia)) return 'La App License tiene signos que no corresponden.'
  if (licencia.length % 4) return `La App License parece incompleta: tiene ${licencia.length} caracteres. Revise que incluya el principio y el signo = del final.`
  return null
}

const rutas = {
  'GET estado': () => {
    const l = almacen.ajustes.dji
    return {
      nombre: almacen.ajustes.nombre, puerto: PUERTO_CONTROL, ...entorno, web: PUERTO_WEB, licencia: Boolean(l.appId && l.appKey && l.licencia), reparo: reparoLicencia(l),
      drones: almacen.drones.map(verDron), links: almacen.links.slice(0, 60).map(verLink)
    }
  },
  'POST links': (c) => {
    const etiqueta = texto(c.etiqueta, 60); const minutos = Math.round(Number(c.minutos))
    if (!etiqueta) throw new Rechazo(400, 'Escriba para quién es el link')
    if (!(minutos >= 5 && minutos <= 1440)) throw new Rechazo(400, 'La duración debe estar entre 5 minutos y 24 horas')
    let drones = null
    if (Array.isArray(c.drones)) {
      drones = almacen.drones.map((d) => d.id).filter((id) => c.drones.includes(id))
      if (!drones.length) throw new Rechazo(400, 'Elija al menos un dron')
    }
    const x = almacen.crearLink({ etiqueta, minutos, datos: c.datos !== false, drones, mide: c.mide === true })
    log(`Link creado: ${x.id} (${minutos} min)`)
    return verLink(x)
  },
  'POST anular': (c) => {
    const x = almacen.anularLink(texto(c.id, 40))
    if (!x) throw new Rechazo(404, 'Ese link no existe')
    for (const e of espectadores) if (e.link.id === x.id) despedir(e)
    log(`Link anulado: ${x.id}`)
    return verLink(x)
  },
  'POST drones': (c) => {
    const nombre = texto(c.nombre, 40)
    if (!nombre) throw new Rechazo(400, 'Escriba un nombre para el dron')
    const d = almacen.agregarDron(nombre)
    if (!d) throw new Rechazo(400, 'Ya hay 12 drones, que es el máximo')
    abrirCanal(d); avisarLista()
    log(`Dron agregado: ${nombre}`)
    return verDron(d)
  },
  'POST dron': (c) => {
    const d = almacen.dron(texto(c.id, 40))
    if (!d) throw new Rechazo(404, 'Ese dron no existe')
    if (c.accion === 'renombrar') {
      const nombre = texto(c.nombre, 40)
      if (!nombre) throw new Rechazo(400, 'Escriba un nombre para el dron')
      almacen.cambiarDron(d, { nombre }); avisarLista()
      return verDron(d)
    }
    if (c.accion === 'claves') {
      almacen.cambiarDron(d, almacen.clavesNuevas())
      canales.get(d.id).apagar('se cambiaron las claves'); telemetria.expulsar(d.id)
      log(`Claves nuevas para ${d.nombre}`)
      return verDron(d)
    }
    if (c.accion === 'quitar') {
      almacen.quitarDron(d.id)
      canales.get(d.id).apagar('se quitó el dron')
      telemetria.expulsar(d.id); canales.delete(d.id); seguimientos.delete(d.id); miradas.delete(d.id); avisarLista()
      log(`Dron quitado: ${d.nombre}`)
      return { ok: true }
    }
    throw new Rechazo(400, 'Acción desconocida')
  },
  'POST ajustes': (c) => {
    if ('nombre' in c) almacen.ajustes.nombre = texto(c.nombre, 40) || 'Triles'
    if (c.dji && typeof c.dji === 'object') {
      const limpio = (v, max) => cadenaLarga(v).replace(/\s+/g, '').slice(0, max) // al copiar suelen colarse espacios
      const n = { appId: limpio(c.dji.appId, 40), appKey: limpio(c.dji.appKey, 200), licencia: limpio(c.dji.licencia, 2000) }
      if (!n.appId || !n.appKey || !n.licencia) throw new Rechazo(400, 'Complete los tres datos de la licencia')
      almacen.ajustes.dji = n
    }
    almacen.guardar('ajustes')
    return { ok: true }
  }
}

async function api (req, res, ruta) {
  const ip = ipDe(req)
  if (req.method === 'POST' && req.headers['x-dron'] !== '1') throw new Rechazo(403, 'Solicitud no válida')

  // Comprueba una clave, contando los intentos fallidos de cada dirección
  const comprobar = async (codigo, error, prueba) => {
    if (bloqueada(ip)) throw new Rechazo(429, 'Demasiados intentos. Espere 15 minutos.')
    const c = await cuerpo(req)
    const r = prueba(c)
    if (!r) { fallo(ip); throw new Rechazo(codigo, error) }
    fallos.delete(ip)
    return [c, r]
  }

  if (req.method === 'POST') {
    if (ruta === '/api/panel/inicio') {
      if (!almacen.sinClave) throw new Rechazo(409, 'La clave del panel ya fue creada')
      const [c] = await comprobar(401, 'El código de instalación no es correcto', (c) => igual(cadena(c.codigo).trim().toLowerCase(), codigoInicial.toLowerCase()))
      almacen.ponerClave(claveValida(c.clave))
      log('Clave del panel creada')
      return json(res, 200, { ok: true }, abrirSesion(req))
    }
    if (ruta === '/api/panel/entrar') {
      await comprobar(401, 'Clave incorrecta', (c) => almacen.claveCorrecta(cadena(c.clave)))
      return json(res, 200, { ok: true }, abrirSesion(req))
    }
    if (ruta === '/api/piloto/entrar') {
      const [, d] = await comprobar(401, 'Clave incorrecta', (c) => almacen.dronPorPiloto(cadena(c.clave).replace(/\D/g, '')))
      return json(res, 200, {
        ficha: almacen.firmar('piloto', { e: Date.now() + 14 * 3600_000, d: d.id }), dron: d.nombre, nombre: almacen.ajustes.nombre, puerto: PUERTO_CONTROL, control: entorno.control,
        claveVideo: d.claveVideo, datos: { username: d.usuarioDatos, password: d.claveDatos }, dji: almacen.ajustes.dji, espacio: espacio()
      })
    }
    if (ruta === '/api/piloto/estado') {
      const f = almacen.abrir('piloto', (await cuerpo(req)).ficha)
      const c = f && canales.get(f.d)
      if (!c) throw new Rechazo(401, 'Vuelva a conectar')
      return json(res, 200, { envivo: c.enVivo, aviso: c.aviso, telemetria: Boolean(telemetria.de(f.d)) })
    }
  }

  if (!conSesion(req)) throw new Rechazo(401, 'Inicie sesión', { inicial: almacen.sinClave })
  if (ruta === '/api/panel/salir') return json(res, 200, { ok: true }, { 'Set-Cookie': galleta(req, '', 0) })
  if (ruta === '/api/panel/clave' && req.method === 'POST') {
    const [c] = await comprobar(403, 'La clave actual no es correcta', (c) => almacen.claveCorrecta(cadena(c.actual)))
    almacen.ponerClave(claveValida(c.nueva))
    return json(res, 200, { ok: true }, abrirSesion(req))
  }
  const accion = `${req.method} ${ruta.replace('/api/panel/', '')}`
  if (!Object.hasOwn(rutas, accion)) throw new Rechazo(404, 'No existe')
  json(res, 200, rutas[accion](req.method === 'POST' ? await cuerpo(req) : null))
}

// Identificador de "espacio de trabajo" que exige Pilot 2: fijo para cada instalación
function espacio () {
  const h = createHash('sha256').update('espacio' + almacen.ajustes.secreto).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`
}

const servidor = http.createServer((req, res) => {
  const ruta = (req.url || '/').split('?')[0]
  if (ruta.startsWith('/api/')) {
    api(req, res, ruta).catch((e) => {
      if (res.headersSent) return
      if (e instanceof Rechazo) return json(res, e.codigo, { error: e.message, ...e.extra })
      const malPedido = e instanceof SyntaxError
      if (!malPedido) log('Error: ' + e.message)
      json(res, malPedido ? 400 : 500, { error: 'No se pudo completar. Intente otra vez.' })
    })
    return
  }
  if (ruta === '/') { res.writeHead(302, { ...seguridad, Location: '/panel' }); res.end(); return }
  const a = req.method === 'GET' && Object.hasOwn(archivos, ruta) && archivos[ruta]
  if (!a) { res.writeHead(404, { ...seguridad, 'Content-Type': 'text/plain; charset=utf-8' }); res.end('No existe'); return }
  const fijo = /^\/(lib|fuentes|icono)/.test(ruta)
  res.writeHead(200, { ...seguridad, 'Content-Type': a[0], ...(fijo ? { 'Cache-Control': 'public, max-age=86400' } : {}) })
  // La vista previa del link (por ejemplo en WhatsApp) necesita la dirección completa del logo
  const sitio = /^[a-z0-9.-]+(:\d+)?$/i.test(req.headers.host || '') ? `${cifrada(req) ? 'https' : 'http'}://${req.headers.host}` : ''
  res.end(ruta === '/ver' ? a[1].toString().replace('{{BASE}}', sitio) : a[1])
})

/* ---------- Visores ---------- */

const wss = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false })
const vigilar = (ws) => { ws.vivo = true; ws.on('pong', () => { ws.vivo = true }); ws.on('error', () => {}) }

servidor.on('upgrade', (req, socket, cabeza) => {
  const u = new URL(req.url, 'http://x')
  socket.on('error', () => socket.destroy())
  if (u.pathname === '/ws/ver') return wss.handleUpgrade(req, socket, cabeza, atenderVisor)
  const clave = u.searchParams.get('b')
  const b = u.pathname === '/ws/video' ? boletos.get(clave) : null
  boletos.delete(clave)
  if (b && espectadores.has(b.e) && canales.has(b.dron)) {
    return wss.handleUpgrade(req, socket, cabeza, (ws) => {
      vigilar(ws)
      b.e.videos.add(ws)
      ws.on('close', () => b.e.videos.delete(ws))
      canales.get(b.dron).agregarVisor(ws, (ts) => enviar(b.e.ws, { tipo: 'inicio', dron: b.dron, ts }))
    })
  }
  socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
})

function enviar (ws, o) { if (ws.readyState === 1) ws.send(JSON.stringify(o)) }
function despedir (e) {
  enviar(e.ws, { tipo: 'vencido' })
  for (const v of e.videos) v.close(4003, 'vencido')
  e.ws.close(4003, 'vencido')
}

function atenderVisor (ws) {
  let e = null
  let plazo = setTimeout(() => ws.close(), 10_000)
  vigilar(ws)
  ws.on('message', (d) => {
    let m
    try { m = JSON.parse(d.toString()) } catch { return ws.close() }
    if (!m || typeof m !== 'object') return ws.close()
    if (!e) {
      const x = almacen.validarLink(m.p)
      if (!x) { enviar(ws, { tipo: 'vencido' }); return ws.close(4003, 'vencido') }
      clearTimeout(plazo)
      e = { ws, link: x, videos: new Set() }
      plazo = setTimeout(() => despedir(e), x.vence - Date.now())
      espectadores.add(e)
      const drones = listaPara(x)
      enviar(ws, { tipo: 'hola', nombre: almacen.ajustes.nombre, vence: x.vence, ahora: Date.now(), datos: x.datos, drones })
      for (const { id } of drones) {
        enviar(ws, { tipo: 'estado', ...canales.get(id).estado() })
        const t = x.datos && telemetria.de(id)
        if (t) enviar(ws, { tipo: 'datos', dron: id, d: ampliar(id, t) })
        if (x.datos && seguimientos.has(id)) enviar(ws, { tipo: 'rastro', dron: id, p: seguimientos.get(id).recorrido() })
      }
      return
    }
    if (m.pedir === 'video' && typeof m.dron === 'string' && canales.has(m.dron) && ve(e, m.dron) && e.videos.size < 30) {
      const b = randomBytes(18).toString('base64url')
      boletos.set(b, { e, dron: m.dron })
      setTimeout(() => boletos.delete(b), 20_000).unref()
      enviar(ws, { tipo: 'boleto', dron: m.dron, b })
    }
    // Con esto cada visor calcula cuánto retraso tiene lo que está mostrando
    if (typeof m.hora === 'number') {
      const origen = {}
      for (const { id } of listaPara(e.link)) { const c = canales.get(id); if (c && c.origen !== null) origen[id] = [c.origen, Boolean(c.dron.retraso)] }
      enviar(ws, { tipo: 'hora', hora: m.hora, aqui: performance.now(), origen })
    }
    if (m.medida && e.link.mide && canales.has(m.medida.dron) && ve(e, m.medida.dron)) {
      enviar(ws, { tipo: 'guardada', ms: canales.get(m.medida.dron).medir(m.medida.origen) })
    }
  })
  ws.on('close', () => {
    clearTimeout(plazo)
    if (!e) return
    espectadores.delete(e)
    for (const v of e.videos) v.close()
  })
}

telemetria.on('dato', (id, d) => {
  let corte = false
  if (d && d.objetivo) {
    if (!seguimientos.has(id)) seguimientos.set(id, new Seguimiento())
    corte = seguimientos.get(id).anotar(d.objetivo)
  }
  const quienes = [...espectadores].filter((e) => e.link.datos && ve(e, id))
  if (!quienes.length) return // sin nadie mirando no hace falta pedir mapas
  const listo = ampliar(id, d)
  for (const e of quienes) enviar(e.ws, { tipo: 'datos', dron: id, d: listo, corte })
})

setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.vivo === false) { ws.terminate(); continue }
    ws.vivo = false
    ws.ping()
  }
}, 20_000).unref()

/* ---------- Arranque ---------- */

control.listen(PUERTO_CONTROL, () => log(`Control del dron en el puerto ${PUERTO_CONTROL}`))
servidor.listen(PUERTO_WEB, () => log(`Web en el puerto ${PUERTO_WEB}`))
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => process.exit(0))
