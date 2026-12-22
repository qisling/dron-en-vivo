// Sigue el punto que marca el láser de la cámara: por dónde ha pasado, hacia dónde va y a qué velocidad.
// Solo tiene sentido si el piloto mantiene a la persona o el vehículo en el centro de la imagen.
// El recorrido queda en memoria unos minutos y no se guarda en disco.
const VENTANA = 10_000 // tiempo que se promedia: DJI manda un dato cada 2 segundos, y el láser salta algunos metros entre una lectura y otra
const MEMORIA = 10 * 60_000

const GRADO = 111320
const plano = (o, p) => [(p[1] - o[1]) * GRADO * Math.cos(o[0] * Math.PI / 180), (p[0] - o[0]) * GRADO]

export class Seguimiento {
  constructor () { this.puntos = []; this.movimiento = null; this.semovio = 0 }

  // Agrega una lectura. Devuelve true si es un punto nuevo, sin relación con el anterior (la cámara saltó a otro lugar)
  anotar (punto, t = Date.now()) {
    const u = this.puntos[this.puntos.length - 1]
    let corte = !u
    if (u) {
      const s = (t - u.t) / 1000
      corte = s > 20 || Math.hypot(...plano(u.p, punto)) > 25 + s * 40
    }
    this.puntos.push({ p: punto, t, corte })
    while (this.puntos.length > 1200 || t - this.puntos[0].t > MEMORIA) this.puntos.shift()
    this.movimiento = this.calcular(t)
    if (corte) this.semovio = 0
    if (this.movimiento && this.movimiento.vel >= 1.5) this.semovio = t
    return corte
  }

  // Recta que mejor explica los últimos segundos. Si las lecturas saltan más de lo que avanzan, no se afirma nada.
  calcular (t) {
    const xs = []
    for (let i = this.puntos.length - 1; i >= 0; i--) {
      if (t - this.puntos[i].t > VENTANA) break
      xs.push(this.puntos[i])
      if (this.puntos[i].corte) break
    }
    const n = xs.length; const dura = n ? (t - xs[n - 1].t) / 1000 : 0
    if (n < 4 || dura < 4) return null
    const q = xs.map((x) => [(x.t - t) / 1000, ...plano(xs[0].p, x.p)])
    const m = [0, 1, 2].map((k) => q.reduce((s, x) => s + x[k], 0) / n)
    const tt = q.reduce((s, x) => s + (x[0] - m[0]) ** 2, 0)
    const v = [1, 2].map((k) => q.reduce((s, x) => s + (x[0] - m[0]) * (x[k] - m[k]), 0) / tt)
    const error = Math.sqrt(q.reduce((s, x) => s + (x[1] - m[1] - v[0] * (x[0] - m[0])) ** 2 + (x[2] - m[2] - v[1] * (x[0] - m[0])) ** 2, 0) / n)
    const vel = Math.hypot(...v)
    if (vel < 0.6 && error < 4) return { vel: 0, rumbo: null }
    if (vel < 0.6 || vel * dura < 3 * error) return null
    return { vel, rumbo: (Math.atan2(v[0], v[1]) * 180 / Math.PI + 360) % 360 }
  }

  // Dónde estaba lo que se venía siguiendo cuando el láser dejó de marcarlo
  perdido (t = Date.now()) {
    const u = this.puntos[this.puntos.length - 1]
    return u && t - u.t > 2500 && t - u.t < MEMORIA && u.t - this.semovio < 60_000 ? { p: u.p, hace: t - u.t } : null
  }

  recorrido () { return this.puntos.map((x) => [x.p[0], x.p[1], x.corte ? 1 : 0]) }
}
