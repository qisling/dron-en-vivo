/* global mpegts */
// Mide el retraso completo, de la cámara del dron a esta pantalla, sin cronómetro:
// la pantalla cambia entre blanco y negro a un ritmo al azar, el dron la filma, y aquí se busca
// ese mismo ritmo en el video que llega. El desfase entre ambos es el retraso.
(() => {
  'use strict'
  const $ = (id) => document.getElementById(id)
  const video = $('video')
  const ficha = new URLSearchParams(location.hash.slice(1)).get('p') || ''
  const base = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host
  const DURA = 25000; const MAXIMO = 10000; const PASO = 10; const COL = 32; const FIL = 18

  let ws = null; let dron = null; let estado = { envivo: false }; let sesion = -1; let jugador = null; let midiendo = false; let fin = false
  let inicioVideo = null; let relojes = []; let alGuardar = null

  const chip = (e, t) => { $('estado').dataset.e = e; $('estado').textContent = t }
  function pintar () {
    if (fin) return
    const listo = estado.envivo && video.readyState >= 3 && video.currentTime > 0
    chip(listo ? 'vivo' : 'espera', listo ? 'En vivo' : estado.envivo ? 'Cargando' : 'Sin señal')
    if (!midiendo) $('medir').disabled = !listo
  }
  function apagar () {
    sesion = -1
    if (!jugador) return
    const j = jugador; jugador = null
    try { j.unload(); j.detachMediaElement(); j.destroy() } catch (e) { /* ya estaba cerrado */ }
  }
  function encender (boleto) {
    apagar(); sesion = estado.sesion; inicioVideo = null
    // Los mismos ajustes del visor, para medir lo que de verdad ve quien mira
    jugador = mpegts.createPlayer(
      { type: 'flv', isLive: true, hasAudio: false, hasVideo: true, url: base + '/ws/video?b=' + encodeURIComponent(boleto) },
      { enableStashBuffer: false, lazyLoad: false, autoCleanupSourceBuffer: true, liveBufferLatencyChasing: true, liveBufferLatencyMaxLatency: 3, liveBufferLatencyMinRemain: 0.5, liveSync: true, liveSyncMaxLatency: 0.8, liveSyncTargetLatency: 0.45, liveSyncPlaybackRate: 1.2 })
    jugador.attachMediaElement(video); jugador.load(); video.play().catch(() => {})
  }
  function conectar () {
    if (fin) return
    ws = new WebSocket(base + '/ws/ver')
    ws.onopen = () => ws.send(JSON.stringify({ p: ficha }))
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data)
      if (m.tipo === 'vencido') { fin = true; apagar(); $('medir').disabled = true; chip('espera', 'Link vencido'); decir('Esta prueba venció', 'Ábrala otra vez desde el panel, en el dron que quiere medir.') }
      if (m.tipo === 'hola') dron = (m.drones[0] || {}).id
      if (m.tipo === 'boleto') encender(m.b)
      if (m.tipo === 'inicio') inicioVideo = m.ts
      if (m.tipo === 'hora') { const ya = performance.now(); const viaje = ya - m.hora; relojes = [...relojes.slice(-11), { viaje, desfase: m.aqui - ya + viaje / 2 }] }
      if (m.tipo === 'guardada' && alGuardar) alGuardar(m.ms)
      if (m.tipo === 'estado' && m.dron === dron) {
        estado = m
        if (!m.envivo) apagar()
        else if (m.sesion !== sesion) ws.send(JSON.stringify({ pedir: 'video', dron }))
      }
      pintar()
    }
    ws.onclose = () => { apagar(); estado = { envivo: false }; pintar(); if (!fin) setTimeout(conectar, 2000) }
  }
  setInterval(() => { if (ws && ws.readyState === 1 && dron) ws.send(JSON.stringify({ hora: performance.now() })) }, 1000)
  function decir (titulo, texto) { $('titulo').textContent = titulo; $('texto').textContent = texto }

  /* ---------- Medición ---------- */

  const espera = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

  async function medir () {
    midiendo = true
    $('medir').disabled = true; $('resultado').hidden = true; $('nota').textContent = ''
    const lienzo = document.createElement('canvas'); lienzo.width = COL; lienzo.height = FIL
    const g = lienzo.getContext('2d', { willReadFrequently: true })
    const cuadros = []; const cambios = []; const deSesion = sesion
    let activo = true

    // Cada cuadro del video se reduce a 32 x 18 niveles de brillo. m: su lugar en el video; t: hora en que se mostró
    let visto = 0
    const tomar = (t, m) => {
      g.drawImage(video, 0, 0, COL, FIL)
      const p = g.getImageData(0, 0, COL, FIL).data; const v = new Float32Array(COL * FIL)
      for (let i = 0; i < v.length; i++) v[i] = 0.3 * p[i * 4] + 0.59 * p[i * 4 + 1] + 0.11 * p[i * 4 + 2]
      cuadros.push({ t, m, v }); visto = m
    }
    let aviso = 0
    if (video.requestVideoFrameCallback) {
      const cb = (ahora, dato) => { if (!activo) return; aviso = performance.now(); tomar(dato.expectedDisplayTime || ahora, dato.mediaTime * 1000); video.requestVideoFrameCallback(cb) }
      video.requestVideoFrameCallback(cb)
    }
    // Respaldo para navegadores que no avisan cada cuadro
    const cb = (ahora) => { if (!activo) return; const m = video.currentTime * 1000; if (ahora - aviso > 300 && m > visto) tomar(ahora, m); requestAnimationFrame(cb) }
    requestAnimationFrame(cb)

    const d = $('destello'); d.hidden = false
    let dormida = null
    try { dormida = await navigator.wakeLock.request('screen') } catch (e) { /* no disponible */ }
    const inicio = performance.now(); let claro = false
    // Nunca menos de 450 ms entre cambios: queda bajo el límite recomendado de 3 destellos por segundo
    while (performance.now() - inicio < DURA) {
      claro = !claro
      const c = claro
      await new Promise((resolve) => requestAnimationFrame((t) => { d.classList.toggle('claro', c); cambios.push({ t, c: c ? 1 : 0 }); resolve() }))
      $('cuenta').textContent = Math.max(0, Math.ceil((DURA - (performance.now() - inicio)) / 1000))
      await espera(450 + Math.random() * 650)
    }
    const termino = performance.now()
    $('cuenta').textContent = 'Calculando'
    await espera(2500)
    activo = false
    d.hidden = true; d.classList.remove('claro')
    if (dormida) dormida.release().catch(() => {})
    const r = sesion !== deSesion || !relojes.length || inicioVideo === null
      ? { error: 'El video se cortó durante la medición. Vuelva a medir.' }
      : calcular(cuadros, cambios, inicio, termino)
    if (!r.error) {
      const desfase = relojes.reduce((a, b) => b.viaje < a.viaje ? b : a).desfase
      const captada = r.cero + desfase - inicioVideo // hora del servidor en que la cámara captó la marca 0
      ws.send(JSON.stringify({ medida: { dron, origen: captada } }))
      // La respuesta trae cuánto demora el tramo del dron hasta el servidor
      r.tramo = await Promise.race([new Promise((resolve) => { alGuardar = resolve }), espera(3000).then(() => null)])
    }
    mostrar(r)
    midiendo = false; pintar()
  }

  const mediana = (xs) => xs.slice().sort((a, b) => a - b)[xs.length >> 1]

  // Resta el promedio de los alrededores: así no molestan los ajustes automáticos de exposición de la cámara
  function limpiar (y) {
    const n = y.length; const s = new Float64Array(n + 1); const k = Math.round(1000 / PASO); const x = new Float64Array(n)
    for (let i = 0; i < n; i++) s[i + 1] = s[i] + y[i]
    for (let i = 0; i < n; i++) { const a = Math.max(0, i - k); const b = Math.min(n, i + k + 1); x[i] = y[i] - (s[b] - s[a]) / (b - a) }
    return x
  }
  function parecido (a, b, d) { // correlación de a(t) con b(t - d)
    let ab = 0; let aa = 0; let bb = 0
    for (let i = d; i < a.length && i - d < b.length; i++) { const p = a[i]; const q = b[i - d]; ab += p * q; aa += p * p; bb += q * q }
    return aa && bb ? ab / Math.sqrt(aa * bb) : 0
  }

  function calcular (cuadros, cambios, inicio, termino) {
    const util = cuadros.filter((c) => c.t >= inicio)
    if (util.length < 60) return { error: 'Llegaron muy pocas imágenes. Revise que el video se vea fluido y vuelva a medir.' }
    const a0 = util[0].t - util[0].m
    for (const c of util) c.s = c.m + a0
    const n = Math.floor((util[util.length - 1].s - inicio) / PASO)
    const patron = new Float64Array(Math.floor((termino - inicio) / PASO))
    for (let i = 0, k = 0; i < patron.length; i++) { while (k + 1 < cambios.length && cambios[k + 1].t <= inicio + i * PASO) k++; patron[i] = cambios[k].c }
    const p = limpiar(patron)
    const serie = (f) => { const y = new Float64Array(n); for (let i = 0, k = 0; i < n; i++) { while (k + 1 < util.length && util[k + 1].s <= inicio + i * PASO) k++; y[i] = f(util[k].v) } return limpiar(y) }

    // Primero, qué zonas de la imagen siguen el ritmo (ahí está la pantalla)
    const zonas = []
    for (let z = 0; z < COL * FIL; z++) {
      const y = serie((v) => v[z]); let mejor = 0
      for (let d = 0; d < MAXIMO / PASO; d += 6) { const r = parecido(y, p, d); if (r > mejor) mejor = r }
      zonas.push({ z, r: mejor })
    }
    zonas.sort((a, b) => b.r - a.r)
    const pantalla = zonas.slice(0, 12).map((x) => x.z)
    const y = serie((v) => pantalla.reduce((s, z) => s + v[z], 0))
    let d0 = 0; let r0 = 0; const rs = []
    for (let d = 0; d < MAXIMO / PASO; d++) { const r = parecido(y, p, d); rs.push(r); if (r > r0) { r0 = r; d0 = d } }
    let otro = 0 // el mejor parecido lejos del elegido: si es casi igual, la medición no es confiable
    rs.forEach((r, d) => { if (Math.abs(d - d0) > 40 && r > otro) otro = r })
    if (r0 < 0.6 || r0 - otro < 0.15) return { error: 'No se distinguió la pantalla en el video. Acerque la cámara, que la pantalla ocupe más imagen, suba su brillo y evite reflejos.', r: r0, otro }
    const cero = a0 - d0 * PASO // hora en que la cámara captó el comienzo del video
    return { ms: mediana(util.map((c) => c.t - c.m)) - cero, cero, r: r0, otro }
  }

  const seg = (ms) => (ms / 1000).toLocaleString('es-CL', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  function mostrar (r) {
    window.ultimaMedicion = r
    if (r.error) { decir('No se pudo medir', r.error); return }
    decir('Retraso medido', 'Es el tiempo desde que algo pasa frente al dron hasta que se ve aquí.')
    const fila = (a, b, clase) => { const x = document.createElement('div'); if (clase) x.className = clase; const dt = document.createElement('dt'); dt.textContent = a; const dd = document.createElement('dd'); dd.textContent = b; x.append(dt, dd); return x }
    const guardada = typeof r.tramo === 'number'
    $('resultado').replaceChildren(fila('Total', seg(r.ms) + ' s', 'total'), ...(guardada ? [fila('Del dron a Triles', seg(r.tramo) + ' s'), fila('De Triles a esta pantalla', seg(Math.max(0, r.ms - r.tramo)) + ' s')] : []))
    $('resultado').hidden = false
    $('nota').textContent = guardada
      ? 'Guardado. Desde ahora, quien mira ve sobre el video el retraso que tiene en su propia pantalla. Mida otra vez si cambia de control, de cámara o de red.'
      : 'No se guardó. Abra la medición desde el panel para que quien mira también vea el retraso.'
    $('medir').textContent = 'Medir otra vez'
  }

  $('medir').onclick = () => { medir().catch((e) => { $('destello').hidden = true; midiendo = false; decir('No se pudo medir', 'Ocurrió un error: ' + e.message); pintar() }) }
  setInterval(pintar, 500)
  if (!mpegts.isSupported()) { fin = true; chip('cae', 'Sin video'); decir('Este navegador no puede mostrar el video', 'Use Chrome, Edge, Firefox o Safari al día.') } else conectar()
})()
