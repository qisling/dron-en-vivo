# Triles

<img src="publico/icono-512.png" width="120" alt="Logo de Triles">

Video y datos de vuelo de varios drones, en vivo y por link.

El nombre viene del trile, un pájaro chileno negro de hombros amarillos. En el logo, las cuatro hélices del dron forman el visor de una cámara, las dos de arriba son los hombros del trile y el centro se enciende en rojo cuando hay video en vivo.

## Cómo funciona

El control de cada dron envía su video a un servidor suyo. Usted crea links que vencen y se los manda a quien deba mirar. Se abren en cualquier navegador, sin instalar nada. Admite hasta 12 drones.

Hay dos formas de usarlo, las dos gratis:

- **En un computador propio.** No pide cuentas ni tarjeta. El computador debe estar encendido y en la misma red que el control. Ideal para probar.
- **En un servidor.** Siempre encendido y con dirección fija. Pide crear una cuenta en Oracle Cloud y verificarla con tarjeta.

## En un computador propio

1. En GitHub toque Code, luego Download ZIP, y descomprima la carpeta.
2. Abra `Iniciar en Windows` o `Iniciar en Mac`. La primera vez descarga lo que falta.
   - Windows puede avisar que no reconoce el archivo: Más información, Ejecutar de todas formas.
   - Mac puede bloquearlo: clic derecho sobre el archivo, Abrir.
   - Si el cortafuegos pregunta por Node.js, permítalo en redes privadas. Si no, el control no podrá conectarse.
3. Se abre el panel en el navegador. Cree su clave.
4. Conecte el control del dron al mismo Wi-Fi que el computador y siga los datos de "Conectar y configurar".

Mientras transmite, deje abierta la ventana negra y evite que el computador se suspenda. En terreno sirve compartir internet desde un teléfono y conectar ahí el computador y el control. Algunas redes públicas o de oficina no dejan que los equipos se vean entre sí.

Límites de esta forma:

- La dirección de los links cambia cada vez que se abre el programa, así que hay que enviarlos de nuevo.
- El túnel gratuito de Cloudflare está pensado para pruebas y no garantiza que esté siempre disponible. El video de quien mira pasa por Cloudflare.
- El computador sube el video una vez por cada persona que mira: unos 3 Mbps por persona y por dron.

Los drones y las claves se guardan en la carpeta `Triles` del usuario.

## En un servidor

**Oracle Cloud, plan Always Free.** Tiene centros en Santiago y Valparaíso.

- Pide tarjeta de crédito, o de débito que funcione como crédito, para verificar la identidad. No acepta prepago ni virtuales.
- Al registrarse elija Chile Central (Santiago) como región principal. Después no se puede cambiar.
- Puede responder "Out of host capacity" si no hay cupo. En ese caso pruebe el otro tipo de servidor gratuito o intente más tarde.
- Puede retirar servidores que pasen 7 días casi sin uso. Se evita pasando la cuenta a "Pay As You Go", que no cobra mientras no supere los límites gratuitos. Ponga una alerta de gasto.

Sirve cualquier otro servidor con Ubuntu 24.04, dirección IP pública y 1 GB de memoria.

### Crear el servidor en Oracle

1. Create instance. Imagen: Canonical Ubuntu 24.04. Tipo: Ampere VM.Standard.A1.Flex con 1 OCPU y 6 GB, o si no hay cupo VM.Standard.E2.1.Micro.
2. Red: subred pública y dirección IPv4 pública.
3. En la lista de seguridad de esa red agregue reglas de entrada TCP desde 0.0.0.0/0 para los puertos 80, 443 y 1935. Sin este paso no funciona nada.

### Instalar

Copie esta carpeta al servidor y ejecute:

    sudo ./instalar.sh

Si tiene un dominio que apunte al servidor: `sudo ./instalar.sh dron.midominio.cl`. No es obligatorio: sin dominio se usa la dirección IP, también con conexión cifrada.

Al terminar muestra la dirección del panel y el código de instalación. Con ese código usted crea su propia clave la primera vez.

Si el navegador advierte sobre el certificado al usar la IP, pruebe con `https://` seguido de la IP con guiones y `.sslip.io` (por ejemplo `https://203-0-113-7.sslip.io/panel`).

Para actualizar, reemplace los archivos y ejecute el instalador otra vez. Conserva drones, links y claves.

## Agregar drones

En el panel, en Drones, escriba el nombre y toque Agregar dron. Cada uno recibe sus propias claves. En "Conectar y configurar" están los datos para su control, y ahí mismo se cambia el nombre, se crean claves nuevas o se quita.

## Conectar un control

**Con datos de vuelo** (Matrice 350, 300 y otros compatibles con DJI Cloud API). En DJI Pilot 2 entre a Servicios en la nube, luego Plataformas abiertas (Open Platforms), y escriba la dirección `https://SU-SERVIDOR/piloto`. Ponga la clave del piloto de ese dron y toque Transmitir. Después vuelva a la vista de cámara.

Requiere una licencia gratuita: en developer.dji.com cree una aplicación de tipo "Cloud API" y copie App ID, App Key y App License en Ajustes del panel. Una licencia sirve para todos los drones.

**Solo video** (cualquier dron que transmita por RTMP). Abra la transmisión en vivo, elija RTMP y escriba la dirección que aparece en el panel para ese dron.

Los nombres de los menús pueden variar según la versión y el idioma. Se transmite la misma imagen que el piloto tiene en pantalla. El video debe ir en H.264.

## Links

Al crear un link elija si muestra todos los drones o solo algunos, y si incluye los datos de vuelo y el mapa. "Anular" corta el video de inmediato a quien lo esté mirando. Con varios drones, quien mira puede ver uno o todos a la vez.

## Retraso

Cada persona ve sobre el video cuánto hace que pasó lo que está mirando. Para que el número sea exacto hay que medirlo una vez por dron:

1. Con el dron transmitiendo, entre al panel y toque **Medir retraso**.
2. Apunte la cámara a esa pantalla, de modo que se vea grande y quieta, y toque **Medir**. La pantalla alterna blanco y negro durante 25 segundos.
3. El resultado queda guardado y se corrige solo si la conexión mejora o empeora.

Antes de medir, el visor muestra "Retraso mayor a…", porque no puede saber lo que demoran la cámara y el control. Mida otra vez si cambia de control, de cámara o de red.

## Calles y seguimiento

Necesita los datos de vuelo (la licencia de DJI en **Ajustes**) y un link que los incluya. Con la imagen sola no se puede saber dónde está el dron.

- **Calle de la imagen:** el visor nombra la calle que está al centro de la imagen y va cambiando a medida que la cámara se mueve. Se calcula con la posición y altura del dron y el ángulo de la cámara, que DJI entrega cada 2 segundos.
- **Con el láser apagado es aproximada**, porque supone que el terreno está a la altura del despegue. El margen se muestra en pantalla. Si la cámara está muy horizontal, se muestra solo hacia dónde apunta, para no nombrar una calle equivocada.
- **Encienda el láser unos segundos al llegar:** corrige la altura del terreno y la orientación de la cámara, y esa corrección sirve 15 minutos en unos 800 m a la redonda.
- **Con el láser encendido** se usa el punto exacto y, si se mueve, se muestra hacia dónde va, a qué velocidad y cuál es la próxima calle. El mapa dibuja el recorrido de los últimos 10 minutos.
- **Si el láser pierde un punto que se movía:** se muestra dónde estaba y hace cuánto, y un círculo con lo que alcanza a recorrer alguien que corre a 12 km/h en línea recta.

El rumbo y la velocidad son los del punto que marca el láser: valen para la persona solo si el piloto la mantiene al centro. Si la cámara barre el lugar, los números siguen a la cámara.

Los nombres vienen de OpenStreetMap, y pueden faltar pasajes o estar desactualizados. El programa pide el cuadro de mapa de unos 2 km donde está el dron, no su posición exacta, y lo guarda. Quien opera ese servicio puede ver qué zona se consultó. Para no usarlo, defina `CALLES_URL=no`; para usar otra fuente con el mismo formato, ponga ahí su dirección. El fondo del mapa del visor también viene de OpenStreetMap.

## En el teléfono

El video queda siempre a la vista. Abajo hay dos barras, **Datos** y **Mapa**, que se abren y se cierran al tocarlas; al abrir una se cierra la otra. Al girar el teléfono, el video ocupa casi toda la pantalla.

## Seguridad: léalo antes de usarlo en una operación

- Entre el servidor y quien mira, todo viaja cifrado.
- **Entre el control y el servidor, el video y los datos viajan sin cifrar.** Para material reservado use una VPN en el control o una red privada.
- Cualquiera que tenga el link puede verlo hasta que venza o se anule. Haga un link por persona.
- El servidor no graba video. El recorrido del punto que marca el láser queda en memoria 10 minutos y no se escribe en disco. Los cuadros de mapa ya usados sí quedan guardados en la carpeta `calles` y muestran qué zonas se vieron: bórrela si eso importa. Tampoco transmite el sonido, para que no se filtre lo que se hable junto al control.
- El mapa y los nombres de calles se piden a OpenStreetMap, así que ese servicio recibe la zona que se está mirando. Para evitarlo, cree los links sin datos de vuelo.

## Datos móviles

Depende de la calidad que envíe el control. A 3 Mbps se gastan cerca de 1,35 GB por hora en cada control; a 10 Mbps, unos 4,5 GB. Se gasta lo mismo por cada dron que mire cada persona. Quien elige "Todos" recibe todos los videos a la vez.

## Probar sin volar

Con Node 22 y ffmpeg instalados en un computador:

    npm install
    node prueba/dron-simulado.js https://SU-SERVIDOR CLAVE_DEL_PILOTO

## Si algo falla

- Ver qué ocurre: `sudo docker compose logs -f`
- No abre la página: los puertos 80 y 443 están cerrados en la red del proveedor.
- "Sin señal": el control no está enviando. Revise su internet y el puerto 1935.
- Video sin datos de vuelo: revise la licencia de DJI y vuelva a entrar desde el control.
- iPhone sin video: necesita iOS 17.1 o posterior.
- El viento se calcula en décimas de m/s, como en el ejemplo oficial de DJI. Compárelo con Pilot 2 en el primer vuelo.
