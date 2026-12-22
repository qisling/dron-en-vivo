// A qué punto del suelo mira la cámara, aunque el láser esté apagado: sale de la posición y altura del dron
// y del ángulo de la cámara, suponiendo el terreno parejo. Cada vez que el láser mide, corrige la altura del
// terreno y pequeños errores de orientación, y esa corrección se sigue usando cerca de ahí.
const GRADO = 111320
const RAD = Math.PI / 180
const VALE = 15 * 60_000 // cuánto dura una corrección hecha con el láser
const CERCA = 800 // y hasta cuántos metros de donde se hizo
const giro = (g) => ((g + 540) % 360) - 180

export class Mirada {
  constructor () { this.ajuste = null; this.dudosa = false }

  // Devuelve { p, exacto, margen }, { rumbo } si está tan horizontal que se podría nombrar la calle equivocada, o null si no se puede saber
  calcular (d, t = Date.now()) {
    if (!d || !d.dron) return null
    const [lat, lon] = d.dron; const porLon = GRADO * Math.cos(lat * RAD)
    const { giroCamara: yaw, inclinacion: pitch, altura } = d
    const angulos = yaw !== null && pitch !== null && altura !== null

    if (d.objetivo) {
      const e = (d.objetivo[1] - lon) * porLon; const n = (d.objetivo[0] - lat) * GRADO; const plano = Math.hypot(e, n)
      if (angulos && plano > 20 && d.laser > plano) {
        const baja = Math.sqrt(d.laser ** 2 - plano ** 2)
        const desvio = giro(Math.atan2(e, n) / RAD - yaw); const cae = Math.atan2(baja, plano) / RAD + pitch
        // Si el láser y el ángulo de la cámara no calzan, no se nombra ninguna calle sin láser
        this.dudosa = Math.abs(desvio) > 20 || Math.abs(cae) > 12
        this.ajuste = this.dudosa ? null : { p: d.objetivo, t, suelo: altura - baja, desvio, cae }
      }
      return { p: d.objetivo, exacto: true, margen: 0 }
    }
    if (!angulos || this.dudosa) return null

    let a = this.ajuste
    const hacia = (dist, g) => [lat + dist * Math.cos(g * RAD) / GRADO, lon + dist * Math.sin(g * RAD) / porLon]
    const probar = () => {
      const g = yaw + (a ? a.desvio : 0); const baja = altura - (a ? a.suelo : 0); const cae = -pitch + (a ? a.cae : 0)
      if (baja < 5) return null // en tierra
      const rumbo = (Math.round(g) + 360) % 360
      if (cae < 3) return { rumbo }
      const dist = cae >= 90 ? 0 : baja / Math.tan(cae * RAD)
      // Margen por un terreno que sube o baja y por la precisión de la cámara; menor si el láser ya midió ahí
      const [suelo, grados] = a ? [3, 0.5] : [15, 1.5]
      const margen = Math.hypot(suelo / Math.tan(Math.min(cae, 89) * RAD), baja / Math.sin(Math.min(cae, 90) * RAD) ** 2 * grados * RAD, dist * grados * RAD, 3)
      return margen > 60 ? { rumbo } : { rumbo, p: hacia(dist, g), exacto: false, margen: Math.max(5, Math.round(margen / 5) * 5) }
    }
    if (a && t - a.t > VALE) a = null
    const r = probar()
    if (!a || !r || !r.p || Math.hypot((r.p[0] - a.p[0]) * GRADO, (r.p[1] - a.p[1]) * porLon) < CERCA) return r
    a = null
    return probar()
  }
}
