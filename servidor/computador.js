// Modo computador: sirve los drones desde este equipo, gratis y sin crear cuentas.
// - El control del dron se conecta por la red Wi-Fi local.
// - Quien mira entra por internet mediante un túnel gratuito de Cloudflare (Quick Tunnel).
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { entorno } from './entorno.js'

const [mayor, menor] = process.versions.node.split('.').map(Number)
if (mayor < 22 || (mayor === 22 && menor < 19)) {
  console.error(`Su Node.js es la versión ${process.versions.node} y se necesita la 22.19 o posterior. Descárguelo gratis en https://nodejs.org`)
  process.exit(1)
}
const di = (t) => console.log(t)
const CARPETA = process.env.CARPETA_DATOS || path.join(os.homedir(), 'DronesEnVivo')
const WEB = Number(process.env.PORT || 8080)
const CONTROL = Number(process.env.PUERTO_CONTROL || 1935)
const codigo = randomBytes(5).toString('hex')
mkdirSync(CARPETA, { recursive: true })
Object.assign(process.env, { CARPETA_DATOS: CARPETA, PORT: String(WEB), SIN_HTTPS: 'si', CODIGO_INSTALACION: codigo })

const libre = (puerto) => new Promise((resolve) => {
  const s = net.createServer().once('error', () => resolve(false)).once('listening', () => s.close(() => resolve(true)))
  s.listen(puerto)
})
for (const p of [WEB, CONTROL]) {
  if (!(await libre(p))) { console.error(`El puerto ${p} está ocupado. ¿Ya tiene este programa abierto en otra ventana?`); process.exit(1) }
}

/* ---------- Dirección en la red local ---------- */

const VIRTUAL = /vethernet|virtualbox|vmware|vmnet|docker|^br-|wsl|utun|tailscale|zerotier|hyper-v|loopback|bluetooth/i
function direccionLocal () {
  const orden = (ip) => /^192\.168\./.test(ip) ? 0 : /^172\.20\.10\./.test(ip) ? 1 : /^10\./.test(ip) ? 2 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 3 : 9
  const todas = Object.entries(os.networkInterfaces())
    .flatMap(([nombre, xs]) => xs.filter((x) => x.family === 'IPv4' && !x.internal && !x.address.startsWith('169.254.')).map((x) => ({ ip: x.address, v: VIRTUAL.test(nombre) ? 1 : 0 })))
    .sort((a, b) => a.v - b.v || orden(a.ip) - orden(b.ip))
  return todas.length ? todas[0].ip : null
}
entorno.local = true
entorno.control = direccionLocal()
setInterval(() => {
  const ip = direccionLocal()
  if (ip !== entorno.control) { entorno.control = ip; di(ip ? `La red cambió. Dirección nueva para el control: ${ip}` : 'Este computador se quedó sin red.') }
}, 5000).unref()

await import('./index.js')

/* ---------- Túnel hacia internet ---------- */

const DESCARGA = 'https://github.com/cloudflare/cloudflared/releases/latest/download/'
const PROGRAMA = path.join(CARPETA, process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared')
async function prepararTunel () {
  if (existsSync(PROGRAMA)) return
  di('Descargando el túnel de Cloudflare (solo la primera vez)...')
  const arq = process.arch === 'arm64' ? 'arm64' : 'amd64'
  const archivo = process.platform === 'win32' ? 'cloudflared-windows-amd64.exe' : process.platform === 'darwin' ? `cloudflared-darwin-${arq}.tgz` : `cloudflared-linux-${arq}`
  const r = await fetch(DESCARGA + archivo)
  if (!r.ok) throw new Error('la descarga respondió ' + r.status)
  const temporal = path.join(CARPETA, 'descarga.tmp')
  writeFileSync(temporal, Buffer.from(await r.arrayBuffer()))
  if (archivo.endsWith('.tgz')) {
    if (spawnSync('tar', ['-xzf', temporal, '-C', CARPETA]).status !== 0) throw new Error('no se pudo descomprimir')
    rmSync(temporal)
  } else renameSync(temporal, PROGRAMA)
  if (process.platform !== 'win32') chmodSync(PROGRAMA, 0o755)
}

let tunel = null; let espera = 3000; let cerrando = false
async function abrirTunel () {
  if (cerrando) return
  const otra = (motivo) => {
    entorno.publica = null
    if (cerrando) return
    di(`Sin conexión hacia internet (${motivo}). Reintento en ${Math.round(espera / 1000)} segundos.`)
    setTimeout(abrirTunel, espera); espera = Math.min(espera * 2, 60_000)
  }
  try { await prepararTunel() } catch (e) { return otra(e.message) }
  let hubo = false
  tunel = spawn(PROGRAMA, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${WEB}`], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  const leer = (d) => {
    const m = /https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/.exec(d.toString())
    if (m && entorno.publica !== m[0]) {
      entorno.publica = m[0]; espera = 3000
      di(`Listo para compartir. Los links nuevos usan ${m[0]}`)
      if (hubo) di('OJO: la dirección cambió. Vuelva a enviar los links desde el panel.')
      hubo = true
    }
  }
  tunel.stdout.on('data', leer); tunel.stderr.on('data', leer)
  let avisado = false
  const fin = (motivo) => { if (!avisado) { avisado = true; tunel = null; otra(motivo) } }
  tunel.on('error', (e) => fin(e.message))
  tunel.on('exit', () => fin('se cerró el túnel'))
}
process.on('exit', () => { cerrando = true; if (tunel) tunel.kill() })
if (process.platform === 'win32') process.on('SIGHUP', () => process.exit(0))

const panel = `http://localhost:${WEB}/panel#codigo=${codigo}`
di('')
di(`Panel: http://localhost:${WEB}/panel`)
di(`Código de instalación (solo la primera vez): ${codigo}`)
di(entorno.control ? `Dirección de este computador para el control del dron: ${entorno.control}` : 'Este computador no está conectado a ninguna red.')
di('Deje esta ventana abierta mientras transmite. Para terminar, ciérrela.')
di('')
if (!process.env.SIN_NAVEGADOR) {
  const [orden, ...args] = process.platform === 'win32' ? ['cmd', '/c', 'start', '', panel] : process.platform === 'darwin' ? ['open', panel] : ['xdg-open', panel]
  spawn(orden, args, { stdio: 'ignore', windowsHide: true }).on('error', () => {})
}
abrirTunel()
