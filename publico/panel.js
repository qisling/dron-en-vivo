(() => {
  'use strict'
  const $ = (id) => document.getElementById(id)
  const crear = (etiqueta, clase, texto) => { const e = document.createElement(etiqueta); if (clase) e.className = clase; if (texto) e.textContent = texto; return e }
  let reloj = null
  let drones = []
  let puerto = 1935
  let conLicencia = false
  let lugar = { links: location.origin, control: location.hostname, piloto: location.origin + '/piloto' }

  async function pedir (ruta, datos) {
    const r = await fetch('/api/panel/' + ruta, datos === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Dron': '1' }, body: JSON.stringify(datos) })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) throw Object.assign(new Error(j.error || 'No se pudo completar. Intente otra vez.'), { codigo: r.status, inicial: j.inicial })
    return j
  }

  function fuera (inicial) {
    clearInterval(reloj); reloj = null
    document.body.classList.add('puerta')
    $('dentro').hidden = true; $('estado').hidden = true
    $('inicio').hidden = !inicial; $('entrar').hidden = Boolean(inicial)
    ;(inicial ? ($('codigo').value ? $('nueva1') : $('codigo')) : $('clave')).focus()
  }

  async function refrescar () {
    let e
    try { e = await pedir('estado') } catch (x) {
      if (x.codigo === 401) fuera(x.inicial)
      else { $('estado').hidden = false; $('estado').dataset.e = 'cae'; $('estado').textContent = 'Sin conexión' }
      return
    }
    document.body.classList.remove('puerta')
    $('inicio').hidden = $('entrar').hidden = true; $('dentro').hidden = false; $('estado').hidden = false
    $('titulo').textContent = e.nombre
    if (document.activeElement !== $('nombre')) $('nombre').value = e.nombre
    const vivos = e.drones.filter((d) => d.envivo).length
    $('estado').dataset.e = vivos ? 'vivo' : 'espera'
    $('estado').textContent = vivos ? (vivos === 1 ? '1 en vivo' : `${vivos} en vivo`) : 'Sin señal'
    drones = e.drones; puerto = e.puerto; conLicencia = e.licencia
    // En un computador propio, el control entra por la red local y los links por el túnel
    if (e.local) lugar = { links: e.publica, control: e.control, piloto: e.control && `http://${e.control}:${e.web}/piloto` }
    $('sinTunel').hidden = !e.local || Boolean(e.publica)
    $('sinRed').hidden = !e.local || Boolean(e.control)
    $('licencia').textContent = conLicencia ? 'Guardada. Escríbala de nuevo solo si quiere cambiarla.' : 'Falta. Sin ella funciona el video, pero no los datos de vuelo.'
    pintarDrones(); pintarElegir(); pintarLinks([...e.links.filter((x) => x.ficha), ...e.links.filter((x) => !x.ficha)])
    if (!reloj) reloj = setInterval(refrescar, 4000)
  }

  function boton (texto, f, clase) { const b = crear('button', clase, texto); b.type = 'button'; b.onclick = f; return b }
  async function copia (texto, b) {
    const antes = b.dataset.texto || (b.dataset.texto = b.textContent)
    try { await navigator.clipboard.writeText(texto); b.textContent = 'Copiado' } catch (e) { prompt('Copie el texto:', texto) }
    setTimeout(() => { b.textContent = antes }, 1500)
  }
  const intentar = (f) => async () => { try { await f() } catch (e) { alert(e.message) } refrescar() }

  /* ---------- Drones ---------- */

  const abiertos = new Set()
  let huellaDrones = ''
  function pintarDrones () {
    const h = JSON.stringify([drones, conLicencia, lugar])
    if (h === huellaDrones) return
    huellaDrones = h
    $('drones').replaceChildren(...drones.map((d) => {
      const li = crear('li')
      const fila = crear('div', 'fila')
      const s = crear('span', 'estado', d.envivo ? (d.datos ? 'En vivo, con datos' : 'En vivo, solo video') : (d.datos ? 'Con datos, sin video' : 'Sin señal'))
      s.dataset.e = d.envivo ? 'vivo' : 'espera'
      fila.append(crear('strong', '', d.nombre), s)
      li.append(fila)
      if (d.aviso) li.append(crear('p', 'aviso', d.aviso))
      if (d.envivo) {
        const m = crear('div', 'acciones')
        m.append(boton('Medir retraso', () => medirRetraso(d, location.origin)))
        if (lugar.links && lugar.links !== location.origin) m.append(boton('Medir por internet', () => medirRetraso(d, lugar.links)))
        li.append(m, crear('p', 'tenue', d.retraso
          ? 'Medido el ' + new Date(d.retraso.en).toLocaleString('es-CL', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hour12: false }) + '. Quien mira ve el retraso sobre el video.'
          : 'Sin medir. Mientras tanto, quien mira ve solo el retraso mínimo.'))
      }
      const det = crear('details'); det.open = abiertos.has(d.id)
      det.ontoggle = () => { if (det.open) abiertos.add(d.id); else abiertos.delete(d.id) }
      det.append(crear('summary', '', 'Conectar y configurar'),
        crear('h3', '', 'Con datos de vuelo'),
        crear('p', '', 'En DJI Pilot 2 entre a Servicios en la nube, elija Plataformas abiertas y escriba esta dirección. Le pedirá la clave del piloto.'),
        dato(lugar.piloto || 'Este computador no está conectado a una red'),
        crear('p', 'tenue', 'Clave del piloto para este dron:'), dato(d.clavePiloto.replace(/(\d{5})(\d{5})/, '$1 $2')))
      if (!conLicencia) det.append(crear('p', 'aviso', 'Falta la licencia gratuita de DJI. Agréguela en Ajustes.'))
      det.append(crear('h3', '', 'Solo video'),
        crear('p', '', 'En la vista de cámara abra la transmisión en vivo, elija RTMP y escriba esta dirección. Sirve para cualquier dron que transmita por RTMP.'),
        dato(lugar.control ? `rtmp://${lugar.control}:${puerto}/vivo/${d.claveVideo}` : 'Este computador no está conectado a una red'))
      const a = crear('div', 'acciones')
      a.append(
        boton('Cambiar nombre', intentar(async () => { const n = prompt('Nombre del dron:', d.nombre); if (n) await pedir('dron', { id: d.id, accion: 'renombrar', nombre: n }) })),
        boton('Claves nuevas', intentar(async () => { if (confirm(`¿Crear claves nuevas para ${d.nombre}? Las actuales dejarán de servir y habrá que conectar el control otra vez.`)) await pedir('dron', { id: d.id, accion: 'claves' }) })),
        boton('Quitar', intentar(async () => { if (confirm(`¿Quitar ${d.nombre}? Se corta su transmisión y desaparece de los links.`)) await pedir('dron', { id: d.id, accion: 'quitar' }) }), 'corta'))
      det.append(a); li.append(det)
      return li
    }))
  }
  // Abre la medición con un link propio, de 15 minutos y solo para ese dron
  async function medirRetraso (d, sitio) {
    const w = window.open('', '_blank')
    try {
      const x = await pedir('links', { etiqueta: 'Prueba de retraso, ' + d.nombre, minutos: 15, datos: false, drones: [d.id], mide: true })
      const url = `${sitio}/retraso#p=${x.ficha}`
      if (w) w.location = url; else location.href = url
    } catch (e) { if (w) w.close(); alert(e.message) }
    refrescar()
  }
  function dato (texto) {
    const c = crear('div', 'copia'); const b = boton('Copiar', () => copia(texto, b))
    c.append(crear('code', '', texto), b)
    return c
  }

  /* ---------- Crear link ---------- */

  const marcados = new Set()
  let huellaElegir = ''
  function pintarElegir () {
    $('cuales').hidden = drones.length < 2
    const h = JSON.stringify(drones.map((d) => [d.id, d.nombre]))
    if (h === huellaElegir) return
    huellaElegir = h
    $('algunos').replaceChildren(...drones.map((d) => {
      const l = crear('label', 'casilla'); const c = crear('input'); c.type = 'checkbox'; c.checked = marcados.has(d.id)
      c.onchange = () => { if (c.checked) marcados.add(d.id); else marcados.delete(d.id) }
      l.append(c, ' ' + d.nombre)
      return l
    }))
  }
  $('todos').onchange = () => { $('algunos').hidden = $('todos').checked }

  /* ---------- Links ---------- */

  const falta = (ms) => { const m = Math.max(1, Math.round(ms / 60000)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60 ? (m % 60) + ' min' : ''}`.trim() }
  let huellaLinks = ''
  function pintarLinks (xs) {
    const h = JSON.stringify([xs, lugar.links]) + Math.floor(Date.now() / 60000)
    if (h === huellaLinks) return
    huellaLinks = h
    // Los anulados y vencidos quedan aparte y plegados: sirven de registro, pero no estorban
    const vigentes = xs.filter((x) => x.ficha); const antes = xs.filter((x) => !x.ficha)
    $('vacio').hidden = vigentes.length > 0
    $('anteriores').hidden = !antes.length
    $('cuantos').textContent = `Links anteriores (${antes.length})`
    $('antes').replaceChildren(...antes.map((x) => {
      const li = crear('li', 'fin'); const fila = crear('div', 'fila')
      fila.append(crear('strong', '', x.etiqueta), crear('span', 'tenue', x.anulado ? 'Anulado' : 'Vencido'))
      li.append(fila)
      return li
    }))
    $('lista').replaceChildren(...vigentes.map((x) => {
      const li = crear('li'); const fila = crear('div', 'fila'); const s = crear('span', 'tenue')
      fila.append(crear('strong', '', x.etiqueta), s); li.append(fila)
      const url = `${lugar.links}/ver#p=${x.ficha}`
      s.textContent = 'Quedan ' + falta(x.vence - Date.now())
      const que = (x.drones ? x.drones.join(', ') || 'Ningún dron' : drones.length > 1 ? 'Todos los drones' : '') + (x.datos ? '' : (drones.length > 1 ? ', solo video' : 'Solo video'))
      if (que) li.append(crear('p', 'tenue', que))
      li.append(crear('p', x.mirando ? 'mirando' : 'tenue', x.mirando ? (x.mirando === 1 ? '1 persona mirando' : x.mirando + ' personas mirando') : 'Nadie mirando'))
      const a = crear('div', 'acciones')
      const copiar = boton('Copiar', () => copia(url, copiar))
      copiar.disabled = !lugar.links
      a.append(copiar)
      if (navigator.share && lugar.links) a.append(boton('Compartir', () => navigator.share({ title: 'Video en vivo', url }).catch(() => {})))
      a.append(boton('Anular', intentar(async () => { if (confirm(`¿Anular el link de ${x.etiqueta}? Quien lo esté mirando dejará de ver el video.`)) await pedir('anular', { id: x.id }) }), 'corta'))
      li.append(a)
      return li
    }))
  }

  /* ---------- Formularios ---------- */

  const alEnviar = (form, error, f) => {
    $(form).onsubmit = async (ev) => {
      ev.preventDefault()
      const pon = (t, bien) => { const e = $(error); e.textContent = t; if (e.id === 'resAjustes') e.hidden = !t; e.dataset.bien = String(Boolean(bien)) }
      pon('')
      try { const t = await f(); if (t) pon(t, true); await refrescar() } catch (e) { pon(e.message) }
    }
  }
  alEnviar('inicio', 'errInicio', async () => {
    if ($('nueva1').value !== $('nueva2').value) throw new Error('Las dos claves no son iguales')
    await pedir('inicio', { codigo: $('codigo').value, clave: $('nueva1').value })
    $('nueva1').value = $('nueva2').value = ''
  })
  alEnviar('entrar', 'errEntrar', async () => { await pedir('entrar', { clave: $('clave').value }); $('clave').value = '' })
  alEnviar('agregar', 'errDron', async () => { const d = await pedir('drones', { nombre: $('nombreDron').value }); $('nombreDron').value = ''; abiertos.add(d.id) })
  alEnviar('crear', 'errCrear', async () => {
    await pedir('links', {
      etiqueta: $('etiqueta').value, minutos: Number(document.querySelector('[name=minutos]:checked').value), datos: $('conDatos').checked,
      drones: drones.length < 2 || $('todos').checked ? null : [...marcados]
    })
    $('etiqueta').value = ''
  })
  alEnviar('fNombre', 'resAjustes', async () => { await pedir('ajustes', { nombre: $('nombre').value }); return 'Nombre guardado.' })
  alEnviar('fLicencia', 'resAjustes', async () => {
    await pedir('ajustes', { dji: { appId: $('appId').value, appKey: $('appKey').value, licencia: $('appLic').value } })
    $('appId').value = $('appKey').value = $('appLic').value = ''
    return 'Licencia guardada. Vuelva a entrar desde el control para usarla.'
  })
  alEnviar('fClave', 'resAjustes', async () => { await pedir('clave', { actual: $('actual').value, nueva: $('nueva').value }); $('actual').value = $('nueva').value = ''; return 'Clave cambiada. Se cerraron las demás sesiones.' })
  const conCodigo = /codigo=([0-9a-z-]+)/i.exec(location.hash)
  if (conCodigo) { $('codigo').value = conCodigo[1]; history.replaceState(null, '', location.pathname) }
  $('salir').onclick = async () => { await pedir('salir', {}).catch(() => {}); fuera(false) }
  refrescar()
})()
