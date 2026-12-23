/* global mpegts, L */
(() => {
  'use strict'
  const $ = (id) => document.getElementById(id)
  const crear = (etiqueta, clase, texto) => { const e = document.createElement(etiqueta); if (clase) e.className = clase; if (texto) e.textContent = texto; return e }
  const ficha = new URLSearchParams(location.hash.slice(1)).get('p') || ''
  const ws0 = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host
  const TODOS = 'todos'
  const COLORES = ['#ffd166', '#6fd3ff', '#9be08a', '#ffa9dd', '#ffffff', '#ffb07a']

  let control = null
  let terminado = false
  let reintento = 1000
  let conDatos = false
  let abierto = false // ya se decidió qué paneles parten a la vista
  let vistas = [] // una por dron
  let elegido = null
  let manual = false // el usuario ya eligió por su cuenta
  let relojes = [] // comparaciones entre la hora del servidor y la de este equipo

  const actual = () => vistas.find((v) => v.id === elegido) || null
  const aLaVista = (v) => elegido === TODOS || elegido === v.id
  const conectado = () => Boolean(control && control.readyState === 1)

  /* ---------- Video de un dron ---------- */

  class Vista {
    constructor (d, i) {
      this.id = d.id
      this.color = COLORES[i % COLORES.length]
      this.estado = { envivo: false, sesion: -1, aviso: null }
      this.sesion = -1 // la que se está reproduciendo
      this.jugador = null
      this.congelado = false
      this.avance = { t: 0, en: 0 }
      this.dato = null
      this.datoEn = 0
      this.inicio = null // marca de tiempo de la primera imagen recibida
      this.origen = null // [hora en que la cámara captó la marca 0, si el retraso fue medido]
      this.retraso = null

      this.el = crear('div', 'escena')
      this.video = crear('video')
      Object.assign(this.video, { muted: true, autoplay: true, playsInline: true, disableRemotePlayback: true })
      this.msj = crear('div', 'mensaje')
      this.tit = crear('strong'); this.txt = crear('span'); this.msj.append(document.querySelector('.logo').cloneNode(true), this.tit, this.txt)
      this.tocar = crear('button', 'tocar', 'Tocar para ver el video'); this.tocar.type = 'button'; this.tocar.hidden = true
      this.rotulo = crear('button', 'rotulo'); this.rotulo.type = 'button'
      this.atraso = crear('p', 'atraso')
      this.lugar = crear('p', 'lugar'); this.lugar.hidden = true
      this.rastro = [] // tramos del recorrido del objetivo
      this.cola = [] // datos recientes, para rotular cada imagen con la calle de ese momento y no de después
      this.el.append(this.video, this.msj, this.tocar, this.rotulo, this.atraso, this.lugar)
      this.tocar.onclick = () => this.reproducir()
      this.rotulo.onclick = () => elegir(this.id, true)
      this.video.addEventListener('playing', pintar)
      this.video.addEventListener('canplay', () => { if (this.video.paused) this.reproducir(); pintar() })
      this.nombrar(d.nombre)
    }

    nombrar (n) { this.nombre = n; this.rotulo.textContent = n; this.rotulo.title = 'Ver solo ' + n }

    // Enciende o apaga según haya señal y esté a la vista
    ajustar () {
      if (terminado || !conectado() || !this.estado.envivo || !aLaVista(this)) return this.apagar()
      if (this.sesion === this.estado.sesion) return
      this.apagar()
      this.sesion = this.estado.sesion
      this.avance = { t: 0, en: Date.now() }
      control.send(JSON.stringify({ pedir: 'video', dron: this.id }))
    }

    apagar () {
      this.sesion = -1
      this.congelado = false
      this.inicio = this.retraso = null
      if (!this.jugador) return
      const j = this.jugador; this.jugador = null
      try { j.unload(); j.detachMediaElement(); j.destroy() } catch (e) { /* ya estaba cerrado */ }
    }

    encender (boleto) {
      if (this.sesion === -1 || this.sesion !== this.estado.sesion || this.jugador) return
      const j = mpegts.createPlayer(
        { type: 'flv', isLive: true, hasAudio: false, hasVideo: true, url: ws0 + '/ws/video?b=' + encodeURIComponent(boleto) },
        { enableStashBuffer: false, lazyLoad: false, autoCleanupSourceBuffer: true, liveBufferLatencyChasing: true, liveBufferLatencyMaxLatency: 3, liveBufferLatencyMinRemain: 0.5, liveSync: true, liveSyncMaxLatency: 0.8, liveSyncTargetLatency: 0.45, liveSyncPlaybackRate: 1.2 }
      )
      this.jugador = j
      j.on(mpegts.Events.ERROR, () => { if (this.jugador === j) this.reiniciar(1200) })
      j.attachMediaElement(this.video)
      j.load()
      this.avance = { t: 0, en: Date.now() }
      this.reproducir()
    }

    reiniciar (ms) { this.apagar(); setTimeout(() => { if (!this.jugador) { this.ajustar(); pintar() } }, ms) }
    reproducir () {
      const p = this.video.play()
      if (p) p.then(() => { this.tocar.hidden = true }).catch((e) => { if (e.name === 'NotAllowedError') this.tocar.hidden = false })
    }

    // Una imagen congelada nunca debe parecer "en vivo"
    vigilar (ahora) {
      if (this.sesion === -1 || document.hidden) { this.avance.en = ahora; return }
      if (this.video.currentTime !== this.avance.t) { this.avance = { t: this.video.currentTime, en: ahora }; this.congelado = false; return }
      const quieto = ahora - this.avance.en
      this.congelado = Boolean(this.jugador) && this.video.currentTime > 0 && quieto > 2500 && this.tocar.hidden
      if (quieto > 7000 && this.tocar.hidden) { this.avance.en = ahora; this.reiniciar(0) }
    }

    // Cuánto hace que pasó lo que se está viendo, en milisegundos
    calcular () {
      if (!this.jugador || this.inicio === null || !this.origen || !relojes.length || !this.video.currentTime) { this.retraso = null; return }
      const desfase = relojes.reduce((a, b) => b.viaje < a.viaje ? b : a).desfase
      const r = performance.now() + desfase - this.origen[0] - this.inicio - this.video.currentTime * 1000
      this.retraso = this.retraso === null || Math.abs(r - this.retraso) > 1000 ? r : this.retraso + (r - this.retraso) * 0.3
    }

    alDia () {
      if (!this.jugador || !this.video.buffered.length) return
      const punta = this.video.buffered.end(this.video.buffered.length - 1)
      if (punta - this.video.currentTime > 1.6) this.video.currentTime = punta - 0.4
      this.reproducir()
    }

    get situacion () {
      if (!conectado()) return ['cae', 'Reconectando', 'Reconectando…', 'Se perdió la conexión. Revise su internet.']
      if (!this.estado.envivo) {
        return this.estado.aviso
          ? ['cae', 'Sin video', 'No se puede mostrar el video', this.estado.aviso]
          : ['espera', 'Sin señal', 'El dron no está transmitiendo', 'El video aparecerá aquí apenas comience. No cierre esta página.']
      }
      if (this.congelado) return ['cae', 'Imagen detenida', '', '']
      if (this.jugador && this.video.readyState >= 3 && this.video.currentTime > 0) return ['vivo', 'En vivo', '', '']
      return ['espera', 'Cargando', 'Cargando video…', '']
    }

    pintar () {
      const [e, , titulo, texto] = this.situacion
      this.el.hidden = !aLaVista(this)
      this.msj.hidden = !titulo
      this.msj.classList.toggle('busca', e !== 'cae' || !conectado())
      this.tit.textContent = titulo
      this.txt.textContent = elegido === TODOS ? '' : texto
      const s = e === 'vivo' || this.congelado ? this.retraso : null
      this.atraso.hidden = s === null
      if (s !== null) {
        this.atraso.textContent = (this.origen[1] ? 'Retraso ' : 'Retraso mayor a ') + n(Math.max(0, s) / 1000, 1) + ' s'
        this.atraso.classList.toggle('mucho', s >= 5000)
      }
      this.rotulo.hidden = elegido !== TODOS
      this.rotulo.dataset.e = e
      if (elegido === TODOS) this.rotulo.textContent = this.nombre + (this.congelado ? ': imagen detenida' : '')
    }
  }

  /* ---------- Pantalla ---------- */

  function mensaje (titulo, texto) { $('mensaje').hidden = !titulo; $('msjTitulo').textContent = titulo || ''; $('msjTexto').textContent = texto || '' }
  function chip (e, texto) { if ($('estado').textContent !== texto) $('estado').textContent = texto; $('estado').dataset.e = e }

  function pintar () {
    if (terminado) return
    if (!vistas.length) {
      if (conectado()) { chip('espera', 'Sin drones'); mensaje('Este link no tiene drones disponibles', 'Pida a quien se lo envió que lo revise.') } else { chip('cae', 'Conectando'); mensaje('Conectando…', 'Un momento.') }
      return
    }
    mensaje()
    for (const v of vistas) v.pintar()
    const v = actual()
    if (v) { const s = v.situacion; chip(s[0], s[1]) } else if (!conectado()) chip('cae', 'Reconectando')
    else { const n = vistas.filter((x) => x.estado.envivo).length; chip(n ? 'vivo' : 'espera', n ? `${n} en vivo` : 'Sin señal') }
    for (const b of $('selector').children) {
      b.setAttribute('aria-pressed', String(b.dataset.id === elegido))
      const x = vistas.find((y) => y.id === b.dataset.id)
      if (x) b.dataset.vivo = String(x.estado.envivo)
    }
  }

  function elegir (id, porUsuario) {
    if (porUsuario) { manual = true; zoomManual = false }
    elegido = id
    $('escenas').classList.toggle('varias', id === TODOS)
    $('uno').hidden = id === TODOS; $('varios').hidden = id !== TODOS
    ;(id === TODOS || !actual() ? $('escenas') : actual().el).append($('bPantalla')) // va siempre sobre el video
    vistas.forEach((v) => v.ajustar())
    repartir(); pintar(); datos(); encuadrar(true)
  }
  // Mientras el usuario no elija, se muestra el dron que esté transmitiendo
  function elegirSolo () {
    if (!vistas.length) return
    const v = actual()
    if (elegido !== TODOS && !v) manual = false
    if (manual || (v && v.estado.envivo)) return
    const viva = vistas.find((x) => x.estado.envivo)
    if (viva || !v) elegir((viva || vistas[0]).id)
  }

  function ponerDrones (lista) {
    const antes = vistas
    vistas = lista.map((d, i) => { const v = antes.find((x) => x.id === d.id) || new Vista(d, i); v.nombrar(d.nombre); return v })
    for (const v of antes) if (!vistas.includes(v)) { v.apagar(); if (v.el.contains($('bPantalla'))) $('escenas').append($('bPantalla')); v.el.remove(); quitarDelMapa(v) }
    for (const v of vistas) if (!v.el.isConnected) $('escenas').append(v.el)
    const s = $('selector')
    s.hidden = vistas.length < 2
    s.replaceChildren(...(vistas.length < 2 ? [] : [{ id: TODOS, nombre: 'Todos' }, ...vistas]).map((v) => {
      const b = crear('button', '', v.nombre); b.type = 'button'; b.dataset.id = v.id; b.onclick = () => elegir(v.id, true); return b
    }))
    if (elegido === TODOS && vistas.length < 2) elegido = null
    elegirSolo(); repartir(); pintar(); datos()
  }

  function fin () {
    terminado = true
    $('escenas').append($('bPantalla'))
    vistas.forEach((v) => { v.apagar(); v.el.remove() })
    if (control) control.close()
    $('datos').hidden = $('selector').hidden = true
    $('cuerpo').classList.add('solo')
    $('bMapa').hidden = $('bSeguir').hidden = $('bPantalla').hidden = true
    $('vence').textContent = $('sobre').textContent = ''
    chip('espera', 'Link vencido')
    mensaje('Este link ya no está vigente', 'Venció o fue anulado. Pida uno nuevo a quien se lo envió.')
  }

  /* ---------- Conexión ---------- */

  function conectar () {
    if (terminado) return
    if (!ficha) { fin(); return }
    control = new WebSocket(ws0 + '/ws/ver')
    control.onopen = () => control.send(JSON.stringify({ p: ficha }))
    control.onmessage = (ev) => {
      const m = JSON.parse(ev.data)
      if (m.tipo === 'vencido') return fin()
      if (m.tipo === 'hola') return hola(m)
      if (m.tipo === 'drones') return ponerDrones(m.drones)
      if (m.tipo === 'hora') {
        const ya = performance.now(); const viaje = ya - m.hora
        relojes = [...relojes.slice(-11), { viaje, desfase: m.aqui - ya + viaje / 2 }]
        for (const v of vistas) v.origen = m.origen[v.id] || null
        return
      }
      const v = vistas.find((x) => x.id === m.dron)
      if (!v) return
      if (m.tipo === 'estado') { v.estado = m; v.ajustar(); elegirSolo(); pintar() }
      if (m.tipo === 'boleto') v.encender(m.b)
      if (m.tipo === 'inicio') { v.inicio = m.ts; v.retraso = null }
      if (m.tipo === 'rastro') { v.rastro = []; for (const p of m.p) anotar(v, [p[0], p[1]], p[2]); datos() }
      if (m.tipo === 'datos') {
        v.dato = m.d; v.datoEn = Date.now()
        v.cola = [...v.cola.slice(-30), { d: m.d, en: v.datoEn }]
        if (m.d && m.d.objetivo) anotar(v, m.d.objetivo, m.corte)
        datos()
      }
    }
    control.onclose = () => {
      if (terminado) return
      vistas.forEach((v) => v.apagar()); pintar()
      setTimeout(conectar, reintento)
      reintento = Math.min(reintento * 1.6, 10000)
    }
  }

  function hola (m) {
    reintento = 1000
    if (!mpegts.isSupported()) {
      terminado = true; control.close()
      chip('cae', 'Sin video')
      mensaje('Este navegador no puede mostrar el video', 'En iPhone actualice a iOS 17.1 o posterior. En otros equipos use Chrome, Edge, Firefox o Safari al día.')
      return
    }
    $('titulo').textContent = m.nombre
    document.title = m.nombre + ', video en vivo'
    const vence = new Date(m.vence - (m.ahora - Date.now()))
    $('vence').textContent = 'Vigente hasta las ' + vence.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit', hour12: false }) + '.'
    conDatos = m.datos
    $('datos').hidden = !conDatos
    $('bMapa').hidden = !conDatos; $('bSeguir').hidden = !conDatos || $('mapa').hidden
    if (conDatos && !abierto) { abierto = true; verMapa(!telefono.matches) }
    $('cuerpo').classList.toggle('solo', !conDatos)
    if (conDatos) iniciarMapa()
    relojes = []; preguntarHora()
    ponerDrones(m.drones)
  }

  function preguntarHora () { if (conectado()) control.send(JSON.stringify({ hora: performance.now() })) }
  setInterval(preguntarHora, 2000)
  setInterval(() => {
    if (terminado) return
    const ahora = Date.now()
    vistas.forEach((v) => { v.vigilar(ahora); v.calcular() })
    pintar(); viejos(ahora)
  }, 500)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) vistas.forEach((v) => v.alDia()) })

  /* ---------- Datos de vuelo ---------- */

  const n = (v, dec) => v === null || v === undefined ? '–' : v.toLocaleString('es-CL', { minimumFractionDigits: dec || 0, maximumFractionDigits: dec || 0 })
  const kmh = (v) => v === null ? '–' : n(v * 3.6)
  const con = (v, texto, unidad) => v === null ? '–' : texto + ' ' + unidad
  const RUMBOS = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO']
  const metros = (v) => v === null ? ['–', ''] : v >= 1000 ? [n(v / 1000, 2), 'km'] : [n(v), 'm']
  const VACIO = { velocidad: null, velVertical: null, altura: null, distancia: null, bateria: null, satelites: null, satelitesRtk: null, rtkFijo: false, viento: null, vientoDesde: null, modo: null, rumbo: null, laser: null, laserEstado: null, dron: null, objetivo: null, minutos: null, calle: null, calleObjetivo: null, mov: null, perdido: null, mira: null }
  const baja = (d) => d.bateria !== null && d.bateria <= 25 ? 'baja' : ''

  /* ---------- Dónde está y hacia dónde va ---------- */

  const HACIA = ['norte', 'noreste', 'este', 'sureste', 'sur', 'suroeste', 'oeste', 'noroeste']
  const enCalle = (c) => c ? (c.metros ? `A ${c.metros} m de ${c.nombre}` : c.nombre) : ''
  const hace = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` }
  function anotar (v, p, corte) {
    if (corte || !v.rastro.length) v.rastro.push([])
    const t = v.rastro[v.rastro.length - 1]
    t.push(p)
    if (t.length > 1200) t.shift()
    if (v.rastro.length > 40) v.rastro.shift()
  }
  // Dos líneas: qué calle se ve, y hacia dónde va lo que se sigue
  function situar (d, en) {
    if (!d) return ['', '']
    const { mira } = d
    if (d.objetivo) {
      let mov = ''
      if (d.mov && d.mov.vel) {
        mov = `Va al ${HACIA[Math.round(d.mov.rumbo / 45) % 8]} a ${kmh(d.mov.vel)} km/h`
        const p = d.calleObjetivo && d.calleObjetivo.proxima
        if (p) mov += `. Próxima calle: ${p.nombre}, a\u00a0${p.metros}\u00a0m`
      } else if (d.mov && d.seguido) mov = 'Detenido'
      return [enCalle(d.calleObjetivo), mov]
    }
    const visto = d.perdido ? 'Último punto hace ' + hace(d.perdido.hace + Date.now() - en) + (d.perdido.calle ? ': ' + enCalle(d.perdido.calle) : '') : ''
    if (mira && d.calleObjetivo) return [(mira.margen > 30 && !d.calleObjetivo.metros ? 'Cerca de ' : '') + enCalle(d.calleObjetivo), visto || `Centro de la imagen, margen de ${mira.margen} m`]
    if (mira) return ['Cámara hacia el ' + HACIA[Math.round(mira.rumbo / 45) % 8], visto || (mira.p ? '' : 'Para saber la calle, inclínela más o encienda el láser')]
    return [d.calle ? (d.calle.metros ? `Dron a ${d.calle.metros} m de ` : 'Dron sobre ') + d.calle.nombre : '', visto]
  }
  // El video llega más tarde que los datos: se usa el dato de cuando se captó la imagen que está en pantalla
  function deLaImagen (v, ahora) {
    const atras = ahora - Math.max(0, (v.retraso || 0) - 400)
    while (v.cola.length > 1 && v.cola[1].en <= atras) v.cola.shift()
    return v.cola[0] || { d: null, en: 0 }
  }
  function rotularLugar (v, ahora) {
    const { d, en } = deLaImagen(v, ahora)
    const [a, b] = conDatos && ahora - v.datoEn < 10000 && v.estado.envivo ? situar(d, en) : ['', '']
    const h = a + '\n' + b
    if (v.lugarEra === h) return
    v.lugarEra = h
    v.lugar.hidden = !(a || b)
    v.lugar.classList.toggle('perdido', Boolean(d && d.perdido))
    v.lugar.replaceChildren(...[a && crear('strong', '', a), b && crear('span', '', b)].filter(Boolean))
  }
  // En el teléfono manda el video: los datos y el mapa parten cerrados, y al abrir uno se cierra el otro
  const telefono = matchMedia('(max-width: 899px)')
  function verDatos (si) {
    $('datos').classList.toggle('todo', si)
    $('bMas').setAttribute('aria-expanded', String(si)); $('bMas').textContent = si ? 'Ocultar' : 'Mostrar'
  }
  function verMapa (si) {
    $('mapa').hidden = !si
    $('bMapa').setAttribute('aria-expanded', String(si)); $('bMapa').textContent = si ? 'Ocultar' : 'Mostrar'; $('bSeguir').hidden = !si
    if (si && mapa) { mapa.invalidateSize(); encuadrado = null; encuadrar(true) }
  }
  $('bMas').onclick = () => { const si = !$('datos').classList.contains('todo'); verDatos(si); if (si && telefono.matches) verMapa(false) }
  $('bMapa').onclick = () => { const si = $('mapa').hidden; verMapa(si); if (si && telefono.matches) verDatos(false) }
  $('bAviso').onclick = async () => {
    const v = actual(); const d = v && v.dato
    const punto = d && (d.objetivo || (d.perdido ? d.perdido.p : d.mira && d.mira.p))
    if (!punto) return
    const texto = [...situar(d, v.datoEn).filter(Boolean), 'Hora ' + new Date().toLocaleTimeString('es-CL', { hour12: false }), `https://maps.google.com/?q=${punto[0].toFixed(6)},${punto[1].toFixed(6)}`].join('. ').replace(/\. https/, '\nhttps')
    const b = $('bAviso')
    try { await navigator.clipboard.writeText(texto); b.textContent = 'Copiado' } catch (e) { b.textContent = 'Este navegador no deja copiar' }
    setTimeout(() => { b.textContent = 'Copiar ubicación para enviar' }, 1800)
  }

  function celda (dt, valor, unidad, clase) {
    const d = crear('div', clase); const b = crear('dd', '', valor)
    if (unidad && valor !== '–') b.append(crear('small', '', ' ' + unidad))
    d.append(crear('dt', '', dt), b)
    return d
  }

  function carga (c, v) {
    if (v === null) return c
    const b = crear('div', 'carga'); const i = crear('i'); i.style.width = Math.max(0, Math.min(100, v)) + '%'
    b.append(i); c.append(b)
    return c
  }
  function flecha (c, grados) {
    if (grados === null) return c
    const t = document.createElement('template')
    t.innerHTML = '<svg class="flecha" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1 13 14 8 11 3 14Z" fill="currentColor"/></svg>'
    t.content.firstChild.style.transform = `rotate(${grados}deg)`
    c.querySelector('dd').prepend(t.content)
    return c
  }

  function datos () {
    if (!conDatos || terminado) return
    for (const v of vistas) { moverEnMapa(v); recorrido(v); rotularLugar(v, Date.now()) }
    encuadrar(false)
    if (elegido === TODOS) {
      $('varios').tBodies[0].replaceChildren(...vistas.map((v) => {
        const d = v.dato || VACIO; const tr = crear('tr')
        const th = crear('th'); th.scope = 'row'
        const c = crear('i', 'color'); c.style.background = v.color; th.append(c, v.nombre)
        tr.append(th, crear('td', '', con(d.altura, n(d.altura), 'm')), crear('td', '', con(d.velocidad, kmh(d.velocidad), 'km/h')), crear('td', baja(d), con(d.bateria, n(d.bateria), '%')))
        tr.dataset.id = v.id
        return tr
      }))
      $('sobre').textContent = ''
    } else {
      const v = actual(); const d = (v && v.dato) || VACIO
      const dist = metros(d.distancia)
      $('principales').replaceChildren(
        celda('Altura', n(d.altura), 'm'), celda('Velocidad', kmh(d.velocidad), 'km/h'),
        celda('Distancia', dist[0], dist[1]), carga(celda('Batería', n(d.bateria), '%' + (d.minutos === null ? '' : `, ${d.minutos} min`), baja(d)), d.bateria))
      const sat = d.satelites === null ? '–' : n(Math.max(d.satelites, d.satelitesRtk || 0)) + (d.rtkFijo ? ' RTK' : '')
      $('otros').replaceChildren(
        celda('Vel. vertical', n(d.velVertical, 1), 'm/s'),
        flecha(celda('Rumbo', d.rumbo === null ? '–' : `${n(d.rumbo)}° ${RUMBOS[Math.round(d.rumbo / 45) % 8]}`), d.rumbo),
        celda('Viento', n(d.viento, 1), 'm/s ' + (d.vientoDesde || '')), celda('Satélites', sat),
        celda('Láser', d.laser !== null ? n(d.laser) : (d.laserEstado || '–'), d.laser !== null ? 'm' : ''), celda('Modo', d.modo || '–'))
      punto(0, 'Dron', d.dron, enCalle(d.calle)); punto(1, d.objetivo || !d.mira ? 'Objetivo' : 'Imagen, aprox.', d.mira && d.mira.p, enCalle(d.calleObjetivo))
      $('bAviso').hidden = !(d.objetivo || d.perdido || (d.mira && d.mira.p))
      $('sobre').textContent = d.altura === null ? '' : `${v.nombre}   ${n(d.altura)} m   ${kmh(d.velocidad)} km/h   ${n(d.bateria)} %` + (d.minutos === null ? '' : ` (${d.minutos} min)`) + (d.laser !== null ? `   Láser ${n(d.laser)} m` : '')
    }
    const d = (actual() && actual().dato) || null
    $('resumen').textContent = d && d.altura !== null ? `${n(d.altura)} m   ${kmh(d.velocidad)} km/h   ${n(d.bateria)} %` : ''
    $('resumen').classList.toggle('baja', Boolean(d && baja(d)))
    viejos(Date.now())
  }
  // Los datos con más de 10 segundos se atenúan para que no se tomen por actuales
  function viejos (ahora) {
    for (const v of vistas) rotularLugar(v, ahora)
    if (!conDatos) return
    const viejo = (v) => !v || ahora - v.datoEn > 10000
    $('uno').classList.toggle('viejo', viejo(actual()))
    $('sobre').hidden = viejo(actual())
    for (const tr of $('varios').tBodies[0].rows) tr.classList.toggle('viejo', viejo(vistas.find((v) => v.id === tr.dataset.id)))
    for (const v of vistas) if (v.marca && v.marca.getElement()) v.marca.getElement().classList.toggle('viejo', viejo(v))
  }

  const puntos = []
  function punto (i, nombre, c, calle) {
    if (!puntos[i]) {
      const b = crear('button'); b.type = 'button'
      const v = crear('b'); const k = crear('em'); const s = crear('span')
      b.append(s, v, k)
      b.onclick = async () => {
        if (!puntos[i].c) return
        try { await navigator.clipboard.writeText(puntos[i].c); v.textContent = 'Copiado' } catch (e) { v.textContent = puntos[i].c }
        puntos[i].hasta = Date.now() + 1500
      }
      $('puntos').append(b)
      puntos[i] = { b, s, v, k, c: '', hasta: 0 }
    }
    const p = puntos[i]
    p.c = c ? c[0].toFixed(6) + ', ' + c[1].toFixed(6) : ''
    p.b.disabled = !c
    p.s.textContent = nombre
    p.k.textContent = calle
    p.b.title = c ? 'Copiar coordenadas' : ''
    if (Date.now() > p.hasta) p.v.textContent = p.c || (!i ? 'Sin posición' : nombre === 'Objetivo' ? 'Láser apagado o sin medir' : 'Cámara muy horizontal')
  }

  /* ---------- Mapa ---------- */

  let mapa = null; let seguir = true; let encuadrado = null
  let nuestro = false; let zoomManual = false // si el usuario elige su acercamiento, se respeta
  function iniciarMapa () {
    if (mapa || typeof L === 'undefined') return
    mapa = L.map('mapa').setView([-36.82, -73.05], 11)
    mapa.attributionControl.setPrefix('')
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(mapa)
    // El panel cambia de tamaño al llegar los datos: sin esto el mapa queda descentrado
    new ResizeObserver(() => { mapa.invalidateSize({ animate: false }); encuadrado = null; encuadrar(true) }).observe($('mapa'))
    mapa.on('zoomstart', () => { if (!nuestro) zoomManual = true })
    mapa.on('dragstart', () => { seguir = false; $('bSeguir').setAttribute('aria-pressed', 'false') })
  }
  function moverEnMapa (v) {
    const d = v.dato
    if (!mapa || !d || !d.dron) return quitarDelMapa(v)
    if (!v.marca) {
      v.marca = L.marker(d.dron, { keyboard: false, icon: L.divIcon({ className: 'm-dron', iconSize: [34, 34], html: `<svg width="34" height="34" viewBox="-17 -17 34 34"><path d="M0-14 10 11 0 5-10 11Z" fill="${v.color}" stroke="#14130d" stroke-width="2" stroke-linejoin="round"/></svg>` }) })
      v.marca.on('click', () => elegir(v.id, true)).addTo(mapa)
    }
    v.marca.setLatLng(d.dron)
    if (vistas.length > 1 && v.marcado !== v.nombre) {
      v.marcado = v.nombre
      v.marca.unbindTooltip().bindTooltip(crear('span', '', v.nombre), { permanent: true, direction: 'bottom', offset: [0, 13], className: 'm-nombre' })
    }
    const svg = v.marca.getElement() && v.marca.getElement().firstElementChild
    if (svg) svg.style.transform = `rotate(${d.rumbo || 0}deg)`
    const foco = d.mira && d.mira.p
    if (foco && aLaVista(v)) {
      if (!v.mira) {
        v.mira = L.marker(foco, { keyboard: false, interactive: false, icon: L.divIcon({ className: 'm-obj', iconSize: [26, 26], html: '<svg width="26" height="26" viewBox="-13 -13 26 26"><circle r="8" fill="none" stroke="#14130d" stroke-width="5"/><circle r="8" fill="none" stroke="#ff5b45" stroke-width="3"/><circle r="2.5" fill="#ff5b45" stroke="#14130d"/></svg>' }) }).addTo(mapa)
        v.linea = L.polyline([], { color: '#ff5b45', weight: 2, dashArray: '5 5', interactive: false }).addTo(mapa)
      }
      v.mira.setLatLng(foco).setOpacity(d.mira.exacto ? 1 : 0.6); v.linea.setLatLngs([d.dron, foco])
    } else if (v.mira) { v.mira.remove(); v.linea.remove(); v.mira = v.linea = null }
  }
  // Por dónde ha pasado el objetivo y, si se perdió, hasta dónde pudo llegar corriendo
  const CORRIENDO = 12 / 3.6
  function recorrido (v) {
    if (!mapa) return
    const mostrar = aLaVista(v) && v.rastro.length
    if (mostrar && !v.camino) v.camino = L.polyline([], { color: '#ff5b45', weight: 4, opacity: 0.85, interactive: false }).addTo(mapa)
    if (v.camino) v.camino.setLatLngs(mostrar ? v.rastro : [])
    const p = mostrar && v.dato && v.dato.perdido
    if (!p) { if (v.cerco) { v.cerco.remove(); v.cerco = null } return }
    if (!v.cerco) {
      v.cerco = L.circle(p.p, { radius: 1, color: '#ffbe5c', weight: 2, dashArray: '6 6', fillOpacity: 0.12, interactive: false })
        .bindTooltip('Alcance corriendo', { permanent: true, direction: 'bottom', className: 'm-nombre' }).addTo(mapa)
    }
    v.cerco.setLatLng(p.p).setRadius(Math.min(1500, 15 + p.hace / 1000 * CORRIENDO))
  }
  function quitarDelMapa (v) {
    v.marcado = null
    for (const k of ['marca', 'mira', 'linea', 'camino', 'cerco']) if (v[k]) { v[k].remove(); v[k] = null }
  }
  function ajustarMapa (f) { nuestro = true; f(); nuestro = false }
  function encuadrar (cambio) {
    if (!mapa || !seguir || $('mapa').hidden) return
    if (elegido === TODOS) {
      const ps = vistas.filter((v) => v.marca).map((v) => v.marca.getLatLng())
      if (!ps.length) return
      const caja = L.latLngBounds(ps)
      if (encuadrado !== TODOS || !mapa.getBounds().contains(caja)) ajustarMapa(() => mapa.fitBounds(caja, { maxZoom: 16, padding: [64, 48], animate: false }))
      encuadrado = TODOS
      return
    }
    const v = actual()
    if (!v || !v.marca) return
    // Con objetivo, el mapa muestra a la vez el dron, el objetivo y, si se perdió, su alcance
    const d = v.dato; const foco = d && ((d.perdido && d.perdido.p) || (d.mira && d.mira.p))
    if (foco && zoomManual) { mapa.panTo(foco); encuadrado = null; return }
    if (foco) {
      const caja = L.latLngBounds([v.marca.getLatLng(), foco])
      if (v.cerco) caja.extend(v.cerco.getBounds())
      if (d.mira && d.mira.p) caja.extend(d.mira.p)
      const sobra = mapa.getBoundsZoom(caja) - mapa.getZoom()
      if (encuadrado !== 'par' + v.id || sobra < 0 || (sobra > 1 && mapa.getZoom() < 17)) ajustarMapa(() => mapa.fitBounds(caja, { maxZoom: 17, padding: [36, 36], animate: false }))
      encuadrado = 'par' + v.id
      return
    }
    if (encuadrado !== v.id) ajustarMapa(() => mapa.setView(v.marca.getLatLng(), 16, { animate: false }))
    else mapa.panTo(v.marca.getLatLng(), { animate: !cambio })
    encuadrado = v.id
  }
  $('bSeguir').onclick = () => {
    seguir = !seguir; $('bSeguir').setAttribute('aria-pressed', String(seguir))
    if (seguir) { zoomManual = false; encuadrado = null; encuadrar(true) }
  }

  /* ---------- Pantalla completa ---------- */

  const escenas = $('escenas')
  // Con varios drones, elige las columnas que dejan cada video lo más grande posible
  function repartir () {
    const amplia = innerWidth >= 900 || document.fullscreenElement || escenas.classList.contains('llena')
    let mejor = 1; let area = 0
    const total = vistas.length; const W = escenas.clientWidth; const H = escenas.clientHeight
    for (let c = 1; c <= total; c++) { const w = Math.min(W / c, H / Math.ceil(total / c) * 16 / 9); if (w > area) { area = w; mejor = c } }
    const apaisado = !amplia && innerWidth > innerHeight
    escenas.style.gridTemplateColumns = elegido === TODOS ? `repeat(${amplia ? mejor : apaisado ? 2 : 1}, minmax(0, 1fr))` : ''
  }
  new ResizeObserver(repartir).observe(escenas)
  document.addEventListener('fullscreenchange', repartir)
  const salirLlena = () => { escenas.classList.remove('llena'); document.body.style.overflow = ''; repartir() }
  const llena = () => { escenas.classList.add('llena'); document.body.style.overflow = 'hidden'; repartir() }
  $('bPantalla').onclick = () => {
    if (document.fullscreenElement) return document.exitFullscreen()
    if (escenas.classList.contains('llena')) return salirLlena()
    if (escenas.requestFullscreen) escenas.requestFullscreen().catch(llena)
    else llena()
  }
  escenas.addEventListener('click', (e) => { if (escenas.classList.contains('llena') && !e.target.closest('button')) salirLlena() })
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') salirLlena() })

  window.addEventListener('hashchange', () => location.reload())
  conectar()
})()
