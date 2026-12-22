/* Página que abre DJI Pilot 2 en el control. Escrita con sintaxis antigua a propósito:
   el navegador interno del control puede no estar al día. */
(function () {
  'use strict'
  function $ (id) { return document.getElementById(id) }
  var puente = window.djiBridge
  var cfg = null
  var pedido = 0

  function paso (id, clase) { $(id).className = clase }
  function nota (texto) { $('nota').hidden = !texto; $('nota').textContent = texto || '' }
  // Cada función del puente responde un texto JSON: {code, message, data}
  function llamar (nombre) {
    var args = Array.prototype.slice.call(arguments, 1)
    try {
      var r = puente[nombre].apply(puente, args)
      if (typeof r !== 'string') return { ok: r !== false, data: r }
      var o = JSON.parse(r)
      return { ok: o.code === 0, data: o.data, mensaje: o.message }
    } catch (e) { return { ok: false, mensaje: String(e.message || e) } }
  }

  function enviar (ruta, datos, listo, fallo) {
    var x = new XMLHttpRequest()
    x.open('POST', ruta)
    x.setRequestHeader('Content-Type', 'application/json')
    x.setRequestHeader('X-Dron', '1')
    x.onload = function () {
      var j = {}
      try { j = JSON.parse(x.responseText) } catch (e) { /* respuesta vacía */ }
      if (x.status === 200) listo(j)
      else fallo(j.error || 'No se pudo conectar.')
    }
    x.onerror = function () { fallo('Sin conexión con el servidor. Revise el internet del control.') }
    x.send(JSON.stringify(datos))
  }

  $('entrar').onsubmit = function (ev) {
    ev.preventDefault()
    $('error').textContent = ''
    enviar('/api/piloto/entrar', { clave: $('clave').value }, function (j) {
      cfg = j
      cfg.control = cfg.control || location.hostname
      cfg.rtmp = 'rtmp://' + cfg.control + ':' + cfg.puerto + '/vivo/' + cfg.claveVideo
      $('titulo').textContent = cfg.nombre
      $('dron').textContent = cfg.dron
      $('clave').value = ''
      document.body.className = 'piloto'
      $('entrar').hidden = true
      $('dentro').hidden = false
      $('rtmp').textContent = cfg.rtmp
      iniciar()
      revisar()
      setInterval(revisar, 2000)
    }, function (t) { $('error').textContent = t })
  }

  // El servidor confirma lo que de verdad está llegando
  function revisar () {
    enviar('/api/piloto/estado', { ficha: cfg.ficha }, function (e) {
      paso('pVideo', e.envivo ? 'ok' : pedido ? 'va' : '')
      if (e.telemetria) paso('pDatos', 'ok')
      if (e.aviso) nota(e.aviso)
      else if (e.envivo) { nota(''); pedido = 0 } else if (pedido && Date.now() - pedido > 15000) nota('El servidor todavía no recibe video. Entre a la vista de cámara y compruebe que haya imagen e internet en el control.')
      if (e.envivo && puente && $('manual').hidden) { $('transmitir').hidden = true; $('detener').hidden = false }
    }, function () { paso('pVideo', '') })
  }

  function soloManual (texto) {
    nota(texto)
    $('manual').hidden = false
    $('transmitir').hidden = true
    $('ayuda').hidden = true
  }

  function iniciar () {
    if (!puente) { soloManual('Abra esta página desde DJI Pilot 2 (Servicios en la nube, Plataformas abiertas). También puede transmitir a mano con la dirección de abajo.'); return }
    if (!cfg.dji.appId || !cfg.dji.appKey || !cfg.dji.licencia) { paso('pLicencia', 'mal'); soloManual('El servidor no tiene la licencia de DJI. Puede transmitir solo video con la dirección de abajo.'); return }

    var v = llamar('platformVerifyLicense', cfg.dji.appId, cfg.dji.appKey, cfg.dji.licencia)
    var listo = llamar('platformIsVerified')
    if (!v.ok || !listo.ok || listo.data === false) { paso('pLicencia', 'mal'); soloManual('DJI no aceptó la licencia: ' + (v.mensaje || 'revise App ID, App Key y licencia') + '. Puede transmitir solo video con la dirección de abajo.'); return }
    paso('pLicencia', 'ok')

    llamar('platformSetWorkspaceId', cfg.espacio)
    llamar('platformSetInformation', cfg.nombre, cfg.dron, 'Video y datos de vuelo')

    window.alConectar = function (r) { paso('pDatos', r === true || r === 'true' || r === 1 ? 'ok' : '') }
    var d = llamar('platformLoadComponent', 'thing', JSON.stringify({ host: 'tcp://' + cfg.control + ':' + cfg.puerto, username: cfg.datos.username, password: cfg.datos.password, connectCallback: 'alConectar' }))
    if (!d.ok) paso('pDatos', 'mal')
    setInterval(function () {
      var c = llamar('thingGetConnectState')
      if (c.ok) paso('pDatos', c.data === true || c.data === 'true' ? 'ok' : '')
    }, 3000)

    window.alTransmitir = function () {}
    llamar('platformLoadComponent', 'liveshare', JSON.stringify({ videoPublishType: 'video-demand-aux-manual', statusCallback: 'alTransmitir' }))
  }

  $('transmitir').onclick = function () {
    nota('')
    var a = llamar('liveshareSetConfig', 2, JSON.stringify({ url: cfg.rtmp })) // 2 = RTMP
    var b = llamar('liveshareStartLive')
    if (!a.ok && !b.ok) { nota('Pilot 2 no pudo iniciar: ' + (b.mensaje || a.mensaje || 'sin detalle') + '. Compruebe que la cámara muestre imagen.'); $('manual').hidden = false; return }
    pedido = Date.now()
    paso('pVideo', 'va')
    $('transmitir').hidden = true
    $('detener').hidden = false
  }
  $('detener').onclick = function () {
    llamar('liveshareStopLive')
    pedido = 0
    paso('pVideo', '')
    $('detener').hidden = true
    $('transmitir').hidden = false
  }
})()
