// Telemetría: recibe por MQTT los datos que publica DJI Pilot 2 (Cloud API) y los deja en un formato simple.
// Cada dron entra con su propio usuario, y por ese usuario se sabe de quién es cada dato.
import { EventEmitter } from 'node:events'
import { Aedes } from 'aedes'

const MODOS = {
  0: 'En espera', 1: 'Preparando despegue', 2: 'Listo para despegar', 3: 'Manual', 4: 'Despegue automático',
  5: 'Ruta', 6: 'Panorámica', 7: 'Seguimiento', 8: 'Evasión ADS-B', 9: 'Regreso a casa', 10: 'Aterrizaje automático',
  11: 'Aterrizaje forzoso', 12: 'Aterrizaje con 3 hélices', 13: 'Actualizando', 14: 'Sin conexión', 15: 'APAS',
  16: 'Mando virtual', 17: 'Control remoto en vivo', 18: 'Fijando RTK'
}
const VIENTO = { 1: 'N', 2: 'NE', 3: 'E', 4: 'SE', 5: 'S', 6: 'SO', 7: 'O', 8: 'NO' }
const LASER = { 1: 'Muy cerca', 2: 'Muy lejos', 3: 'Sin señal' }

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const coord = (lat, lon) => {
  const a = num(lat); const o = num(lon)
  return a === null || o === null || (a === 0 && o === 0) || Math.abs(a) > 90 || Math.abs(o) > 180 ? null : [a, o]
}

export function normalizar (d) {
  const cargas = Object.entries(d)
    .filter(([k, v]) => /^\d+-\d+-\d+$/.test(k) && v && typeof v === 'object')
    .map(([, v]) => v)
  const conLaser = cargas.filter((c) => 'measure_target_distance' in c)
  const laser = conLaser.find((c) => c.measure_target_error_state === 0 && c.measure_target_distance > 0) || conLaser[0]
  const laserOk = Boolean(laser && laser.measure_target_error_state === 0 && laser.measure_target_distance > 0)
  const camara = laser || cargas[0]
  const pos = d.position_state || {}
  const bat = d.battery || {}
  const rumbo = num(d.attitude_head)
  const viento = num(d.wind_speed)
  return {
    velocidad: num(d.horizontal_speed),
    velVertical: num(d.vertical_speed),
    altura: num(d.elevation),
    distancia: num(d.home_distance),
    bateria: num(bat.capacity_percent),
    minutos: num(bat.remain_flight_time) === null ? null : Math.round(bat.remain_flight_time / 60),
    satelites: num(pos.gps_number),
    satelitesRtk: num(pos.rtk_number),
    rtkFijo: pos.is_fixed === 2,
    // DJI lo publica en décimas de m/s (así lo convierte su demo oficial)
    viento: viento === null ? null : viento / 10,
    vientoDesde: VIENTO[d.wind_direction] || null,
    modo: MODOS[d.mode_code] || null,
    rumbo: rumbo === null ? null : (Math.round(rumbo) + 360) % 360,
    camara: camara && num(camara.gimbal_yaw) !== null ? (Math.round(camara.gimbal_yaw) + 360) % 360 : null,
    // DJI mide el giro desde el norte geográfico, y la inclinación desde el horizonte: -90 es hacia abajo
    giroCamara: camara ? num(camara.gimbal_yaw) : null,
    inclinacion: camara ? num(camara.gimbal_pitch) : null,
    laser: laserOk ? laser.measure_target_distance : null,
    laserEstado: laser && !laserOk ? (LASER[laser.measure_target_error_state] || null) : null,
    dron: coord(d.latitude, d.longitude),
    objetivo: laserOk ? coord(laser.measure_target_latitude, laser.measure_target_longitude) : null
  }
}

export async function crearTelemetria ({ buscarDron, log }) {
  const salida = new EventEmitter()
  const porDron = new Map() // id -> { ultima, recibida }
  const clientes = new Set()
  salida.de = (id) => {
    const x = porDron.get(id)
    return x && x.ultima && Date.now() - x.recibida < 10_000 ? x.ultima : null
  }
  const anotar = (id, dato) => { porDron.set(id, { ultima: dato, recibida: Date.now() }); salida.emit('dato', id, dato) }
  salida.expulsar = (id) => {
    porDron.delete(id)
    for (const c of clientes) if (c.dron.id === id) c.close()
  }

  const broker = await Aedes.createBroker({ connectTimeout: 10_000 })
  broker.authenticate = (cliente, usuario, clave, listo) => {
    const dron = buscarDron(usuario, clave)
    if (dron) { cliente.dron = dron; cliente.equipos = new Set(); return listo(null, true) }
    log('Datos de vuelo rechazados: usuario o clave incorrectos')
    const e = new Error('No autorizado'); e.returnCode = 4
    listo(e, false)
  }
  // Un control solo recibe las respuestas dirigidas a él; nunca lo que publican los demás drones
  broker.authorizeForward = (cliente, paquete) => {
    const t = paquete.topic.split('/')
    return paquete.topic.endsWith('_reply') && cliente.equipos && cliente.equipos.has(t[2]) ? paquete : null
  }

  const responder = (topic, original, data) => broker.publish({
    cmd: 'publish', topic, qos: 0, retain: false, dup: false,
    payload: JSON.stringify({ tid: original.tid, bid: original.bid, timestamp: Date.now(), method: original.method, data })
  }, () => {})

  broker.on('publish', (paquete, cliente) => {
    if (!cliente || !cliente.dron) return
    const tema = paquete.topic.split('/')
    let m
    try { m = JSON.parse(paquete.payload.toString()) } catch { return }
    if (!m || typeof m !== 'object') return
    if (cliente.equipos.size < 20) cliente.equipos.add(tema[2])

    // El control avisa que se conectó y espera confirmación antes de enviar datos
    if (tema[0] === 'sys' && tema[3] === 'status') {
      responder(`sys/product/${tema[2]}/status_reply`, m, { result: 0 })
      const naves = m.data && Array.isArray(m.data.sub_devices) ? m.data.sub_devices.length : 0
      log(`${cliente.dron.nombre}: control conectado${naves ? '' : ', sin aeronave'}`)
      if (!naves) anotar(cliente.dron.id, null)
      return
    }
    if (tema[0] !== 'thing') return
    if (tema[3] === 'events' && m.need_reply === 1) {
      responder(`thing/product/${tema[2]}/events_reply`, m, { result: 0 })
      return
    }
    // El control también publica su propio "osd"; el de la aeronave se reconoce por mode_code y rumbo
    if (tema[3] === 'osd' && m.data && 'mode_code' in m.data && 'attitude_head' in m.data) anotar(cliente.dron.id, normalizar(m.data))
  })
  broker.on('clientReady', (c) => clientes.add(c))
  broker.on('clientDisconnect', (c) => clientes.delete(c))
  broker.on('clientError', () => {})
  broker.on('connectionError', () => {})

  salida.atender = (socket) => broker.handle(socket)
  return salida
}
