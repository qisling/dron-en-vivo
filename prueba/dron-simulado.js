// Simula un Matrice 350 con H30T: publica video y datos de vuelo como lo haría el control.
// Uso: node prueba/dron-simulado.js https://servidor CLAVE_DEL_PILOTO [numero]
// El número (1, 2, 3...) sirve para simular varios drones en lugares distintos. Necesita ffmpeg.
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import mqtt from 'mqtt'

const [web, clavePiloto, numero = '1'] = process.argv.slice(2)
if (!web || !clavePiloto) { console.error('Uso: node prueba/dron-simulado.js https://servidor CLAVE_DEL_PILOTO [numero]'); process.exit(1) }
const k = Number(numero)
const r = await fetch(new URL('/api/piloto/entrar', web), { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Dron': '1' }, body: JSON.stringify({ clave: clavePiloto }) })
const cfg = await r.json()
if (!r.ok) { console.error(cfg.error); process.exit(1) }
const servidor = `${new URL(web).hostname}:${cfg.puerto}`
console.log('Simulando', cfg.dron)

const ff = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'warning', '-re',
  '-loop', '1', '-framerate', '30', '-i', fileURLToPath(new URL('escena.jpg', import.meta.url)), '-f', 'lavfi', '-i', 'sine=frequency=300',
  '-vf', `crop=1920:1080:x='540+500*sin(t/${23 + k}+${k})':y='410+380*cos(t/${17 + k}+${k})',scale=1280:720${k % 2 ? '' : ',hue=s=0,eq=contrast=1.25:brightness=0.03'}`,
  '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p', '-g', '60', '-b:v', '2500k',
  '-c:a', 'aac', '-f', 'flv', `rtmp://${servidor}/vivo/${cfg.claveVideo}`], { stdio: ['ignore', 'inherit', 'inherit'] })
ff.on('exit', (c) => process.exit(c || 0))
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { ff.kill(); process.exit(0) })

const c = mqtt.connect(`mqtt://${servidor}`, cfg.datos)
const control = 'RCSIMULADO' + k; const nave = 'M350SIMULADO' + k
const sobre = (o) => JSON.stringify({ tid: 'a', bid: 'b', timestamp: Date.now(), gateway: control, ...o })
c.on('error', (e) => console.error('Datos:', e.message))
c.on('connect', () => {
  c.subscribe(`sys/product/${control}/status_reply`)
  c.publish(`sys/product/${control}/status`, sobre({ method: 'update_topo', data: { domain: '3', type: 119, sub_type: 0, sub_devices: [{ sn: nave, domain: '0', type: 89, sub_type: 0, index: 'A' }] } }))
})
c.on('message', (t) => console.log('El servidor confirmó:', t))
// Alguien que corre dando la vuelta a dos cuadras; cada dos minutos el láser lo pierde por 25 segundos
const M = 1 / 111320; const RUMBO = 62 * Math.PI / 180
function corredor (s, lat, lon) {
  const [L, A] = [240, 120]; const p = (s * 3.6) % (2 * (L + A))
  const [x, y] = p < L ? [p, 0] : p < L + A ? [L, p - L] : p < 2 * L + A ? [2 * L + A - p, A] : [0, 2 * (L + A) - p]
  const e = x * Math.sin(RUMBO) + y * Math.cos(RUMBO); const n = x * Math.cos(RUMBO) - y * Math.sin(RUMBO)
  const salto = () => (Math.random() - 0.5) * 3 // el láser no cae siempre en el mismo punto
  return [lat + (n + salto()) * M, lon + (e + salto()) * M / Math.cos(lat * Math.PI / 180)]
}
let t = 0
setInterval(() => {
  t += 2 // DJI manda un dato cada 2 segundos
  const a = t / 25 + k
  const cLat = -36.8270 + (k - 1) * 0.0012; const cLon = -73.0503 + (k - 1) * 0.0022
  const lat = cLat + Math.cos(a) * 0.0022; const lon = cLon + Math.sin(a) * 0.0028
  const rumbo = ((a * 180 / Math.PI + 90) % 360 + 540) % 360 - 180
  const [oLat, oLon] = corredor(t, cLat, cLon); const perdido = k !== 1 || t % 120 > 90
  // La cámara apunta al corredor; el suelo está 6 m más abajo que el punto de despegue
  const altura = 118.6 - (k - 1) * 40; const dn = (oLat - lat) / M; const de = (oLon - lon) / M * Math.cos(lat * Math.PI / 180); const lejos = Math.hypot(dn, de)
  const giro = Math.atan2(de, dn) * 180 / Math.PI; const inclinacion = -Math.atan2(altura + 6, lejos) * 180 / Math.PI
  c.publish(`thing/product/${control}/osd`, sobre({ data: { capacity_percent: 77, latitude: lat, longitude: lon } }))
  c.publish(`thing/product/${nave}/osd`, sobre({ data: {
    mode_code: 3, attitude_head: Math.round(rumbo), horizontal_speed: 8.4 / k, vertical_speed: -0.3, elevation: altura, height: 140, home_distance: 1240.5 / k,
    battery: { capacity_percent: Math.max(5, (k === 1 ? 64 : 23) - Math.floor(t / 30)), remain_flight_time: 1320 }, position_state: { is_fixed: 2, gps_number: 24, rtk_number: 31, quality: 5 },
    wind_speed: 42, wind_direction: 6, latitude: lat, longitude: lon,
    '83-0-0': { gimbal_pitch: inclinacion, gimbal_roll: 0, gimbal_yaw: giro, measure_target_distance: Math.hypot(lejos, altura + 6), measure_target_latitude: oLat, measure_target_longitude: oLon, measure_target_altitude: 12, measure_target_error_state: perdido ? 3 : 0, payload_index: '83-0-0' }
  } }))
}, 2000)
