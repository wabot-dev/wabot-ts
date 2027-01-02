# Medición de visitas y origen de los leads — Diseño

> Estado: **aprobado el 2027-01-01, fase 1 construida**. Las decisiones están en la sección 13, y lo que cambió al construir, en la 15.
> "Medido" es lo que se comprobó en Chrome o se leyó en el código de la 3.0. Las reglas de Google, Meta y WhatsApp salen de sus páginas, leídas ese día (sección 14).

## 1. Objetivo

Que una app hecha con Wabot sepa, sin conectar nada externo:

1. cuántos visitantes tiene, de dónde vienen y qué hacen;
2. **qué campaña trajo cada lead**, aunque la venta ocurra días después y en otro lugar;
3. lo mismo cuando la persona no llena un formulario, sino que escribe por chat o llama.

## 2. Principios

- **Wabot mide, guarda y responde preguntas. La app decide qué medir y qué mostrar.**
- **Apagado** hasta que la app lo enciende.
- **No toca la interfaz.** Wabot no muestra nada al visitante, no trae panel y no opina sobre avisos ni permisos: ni en la skill, ni al arrancar.
- **No se guarda** la IP, lo que se escribe, ni los parámetros de la URL que no sean de campaña.
- **Medir nunca rompe la app.** Si falla el guardado, queda en el log y la página o la acción siguen.
- **Lo que llega del navegador se puede falsificar.** Sirve para estadísticas, no para dar permisos ni pagar comisiones.

## 3. Quién hace qué

|                                | Wabot                                            | La app                                                    |
| ------------------------------ | ------------------------------------------------ | --------------------------------------------------------- |
| Visitas, páginas, origen, país | Los registra solo                                | Nada                                                      |
| Clics y `@action`              | Los registra solo                                | Da nombre a los importantes, si quiere, y excluye páginas |
| Datos propios (usuario, plan)  | Los guarda con cada evento y filtra por ellos    | Los declara y dice de dónde salen                         |
| Leads, ventas                  | Les pone la campaña de donde vinieron            | Avisa cuando ocurren                                      |
| Memoria del origen             | Ofrece tres niveles (sección 6)                  | Elige el nivel y cuándo empieza a medir                   |
| Datos guardados                | Crea las tablas, resume, borra lo viejo, exporta | Pone la base de datos y los días que se guardan           |
| Panel, avisos, textos          | Nada                                             | Todo                                                      |
| Anuncios                       | Lee lo que trae el enlace                        | Configura los enlaces en Google y Meta (sección 7)        |

## 4. Lo que escribe el desarrollador

**Encenderlo.** Una clase, que el runner descubre como las demás:

```ts
@analytics()
export class ShopAnalytics {}
```

**Con datos propios.** Se declaran con los validadores de siempre. Lo que no está declarado no se guarda, para que no se cuele un dato personal por error:

```ts
export class VisitorData {
  @isOptional()
  @isString()
  @maxLength(64)
  userId?: string

  @isOptional()
  @isIn(['free', 'pro'])
  plan?: 'free' | 'pro'
}

@analytics({
  visitorData: VisitorData,
  events: { lead: LeadEvent, sale: SaleEvent },
  middlewares: [ReadSession], // los mismos de una vista
  remember: 'none', // sección 6
  keepDays: 90,
  timeZone: 'America/Bogota', // para agrupar por día
})
export class ShopAnalytics implements IAnalytics<VisitorData> {
  constructor(private auth: Auth<ShopSession>) {}

  visitorData() {
    if (!this.auth.isAssigned()) return {}
    const { userId, plan } = this.auth.require()
    return { userId, plan }
  }
}
```

El usuario **sale del servidor**, de la sesión que trae la petición. Así no se puede suplantar desde el navegador, y funciona en las páginas `static`, que son la misma copia para todos. Si un middleware rechaza la petición (no hay sesión), el evento se guarda sin esos datos.

**Un lead, con su campaña:**

```ts
@action()
async contact(input: ContactDto) {
  const lead = await this.leads.add(input)
  await this.analytics.record('lead', { form: 'contact' }, { ref: lead.id })
}
```

**La venta, después**, desde cualquier parte (otra página, un cron, una herramienta del bot):

```ts
await this.analytics.record('sale', { value: 120000, currency: 'COP' }, { ref: lead.id })
```

`ref` es el ID que ya usa la app. Wabot encuentra con él el lead y le pone a la venta la misma campaña. La app no tiene que guardar ni pasar el origen. Si quiere mostrarlo en la ficha del lead, lo pide: `originOf(lead.id)`.

**En las páginas**, todo opcional: `data-track="comprar"` da nombre a un botón; `<PageData>` agrega datos de la página (la categoría del producto), como `<Head>` agrega el título; `analytics: false` en `@uiController` o `@view` la excluye.

## 5. De dónde vino: las reglas

Una **visita** empieza con el primer evento, tras 30 minutos sin actividad, o al llegar con una campaña distinta. Su origen se decide al empezar, con lo primero que haya en esta lista:

| Llega con                          | Origen                                                                                                  |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `gclid`, `gbraid` o `wbraid`       | Google Ads, pagado                                                                                      |
| `fbclid` y un `utm_medium` de pago | Meta Ads, pagado                                                                                        |
| Solo `fbclid`                      | Facebook o Instagram, **sin confirmar si fue anuncio**: también va en enlaces de publicaciones normales |
| `utm_*` sin ID de clic             | El que digan: pagado si `utm_medium` es `cpc`, `ppc`, `paid…` (la regla de GA4)                         |
| Un referer de otro sitio           | Buscador, red social, asistente de IA (ChatGPT, Claude, Perplexity) o sitio que enlaza                  |
| Nada                               | Directo                                                                                                 |

- El ID de clic dice la **plataforma**, y los `utm` dicen la **campaña**. Se guardan los dos.
- "Directo" **nunca reemplaza** un origen conocido. Es la misma regla de GA4, así los números se parecen.
- Cada lead guarda el **primer** origen y el **último**. Las consultas usan el último, y el otro queda disponible.
- El ID de clic se guarda tal como llegó: Google y Meta distinguen mayúsculas, y no dicen su largo máximo. Si pasa de 1000 caracteres se descarta entero, no se recorta.

Lo que queda guardado:

```ts
interface IVisitOrigin {
  channel:
    | 'paid_search'
    | 'paid_social'
    | 'paid_other'
    | 'search'
    | 'social'
    | 'ai'
    | 'email'
    | 'referral'
    | 'direct'
    | 'other'
  source?: string // google, instagram, chatgpt.com
  campaign?: string
  campaignId?: string
  adGroupId?: string
  adId?: string
  content?: string // utm_content
  keyword?: string
  maybeAd?: boolean // solo fbclid
  click?: { kind: 'gclid' | 'gbraid' | 'wbraid' | 'fbclid'; id: string; at: number } // ctwa: fase 2
  referrer?: string // solo el dominio
  landing?: string // la ruta, sin parámetros
  certainty: 'exact' | 'probable'
}
```

## 6. Del clic en el anuncio al formulario

La persona llega a `/promo?gclid=…`, mira dos páginas más y llena el formulario en `/contacto`. Ahí la URL ya no dice nada de la campaña. Lo difícil es unir las dos puntas.

**Sin guardar nada en el navegador** ya se logra con certeza cuando:

- el formulario está en la página de llegada;
- se navega en páginas `app: true`, porque el script sigue vivo entre una y otra;
- el formulario está en la página siguiente: el navegador dice la URL completa de la anterior, si es del mismo sitio (medido).

Fuera de esos casos se usa una huella que cambia cada día (IP, navegador y una clave que se borra), como hace Plausible. **Para contar visitantes alcanza. Para atribuir un lead, no siempre:** Chrome en Android manda el mismo texto de navegador en todos los teléfonos, y los operadores móviles comparten una IP entre muchos clientes. Dos personas pueden tener la misma huella. Por eso ese origen se marca `probable`, y nunca `exact`.

La app elige cuánto recordar:

| `remember`             | Qué guarda en el navegador             | El origen del lead es                                                   |
| ---------------------- | -------------------------------------- | ----------------------------------------------------------------------- |
| `'none'` (por defecto) | Nada                                   | Exacto en los tres casos de arriba; si no, probable y solo el mismo día |
| `'visit'`              | Un ID al azar, hasta cerrar la pestaña | Exacto durante la visita                                                |
| `{ days: 90 }`         | Una cookie propia con un ID al azar    | Exacto aunque vuelva días después, en ese navegador                     |

Quien hace pauta normalmente querrá `days`: Google acepta conversiones hasta 30 días después del clic por defecto, y hasta 90 como máximo. La cookie la pone el servidor y JavaScript no la puede leer. Solo lleva el ID: el origen queda en la base de datos.

La app puede empezar en `'none'` y subir el nivel de un visitante en el momento que ella decida, con una llamada desde la página. También puede bajarlo, y entonces Wabot borra la cookie.

**Cómo viaja con el formulario.** `callAction` agrega el ID de la visita en una cabecera. En un `<form>` normal el script agrega un campo oculto, que Wabot quita antes de validar los datos. El desarrollador no escribe nada. Las rutas REST usan la misma cabecera.

**Quien inicia sesión** se reconoce por su `userId` en cualquier dispositivo, con cualquier nivel. Unir lo que hizo ese día antes de entrar es una opción apagada (`linkBeforeLogin`).

## 7. Google Ads y Meta Ads

### Qué hay que configurar en los anuncios

El ID de clic **no trae el nombre de la campaña**. Para verla sin consultar a Google o Meta, los enlaces deben decirla:

| Plataforma | Dónde                                                    | Parámetros                                                                                                                                          |
| ---------- | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Google Ads | Etiquetado automático activo, y plantilla de seguimiento | `utm_source=google&utm_medium=cpc&utm_campaign=…&utm_id={campaignid}&utm_content={creative}&utm_term={keyword}`                                     |
| Meta Ads   | "Parámetros de URL" de cada anuncio                      | `utm_source={{site_source_name}}&utm_medium=paid&utm_campaign={{campaign.name}}&utm_id={{campaign.id}}&utm_term={{adset.id}}&utm_content={{ad.id}}` |

- Google solo entrega IDs, no nombres: `utm_campaign` se escribe a mano en cada campaña, o se ve el ID.
- Conviene tener **las dos cosas**, ID de clic y `utm`: Safari quita `gclid` y `fbclid` en navegación privada y en enlaces abiertos desde Mail y Mensajes, pero deja los `utm`.
- Los parámetros de Meta salen de guías de terceros. Su página oficial no se pudo leer: hay que confirmarlos con un anuncio real.

La skill trae esta tabla como dato. Es configuración de los anuncios, no de la interfaz.

### Anuncios que abren WhatsApp

Aquí no hay página ni formulario: el anuncio abre el chat. Meta manda el origen en el campo `referral` del mensaje: el ID del anuncio (`source_id`), su título y el ID de clic (`ctwa_clid`).

**Hoy Wabot lo pierde.** El canal de WhatsApp Cloud API solo toma el texto y el remitente (`WhatsAppReceiverByCloudApi.ts`). Con Kapso no se sabe: su documentación no menciona el campo, hay que mirar un mensaje real.

El cambio: leer `referral`, guardarlo como origen del chat, y que `record('lead', …)` llamado desde una herramienta del bot lo use. Detalles:

- llega solo en el mensaje que se manda desde el anuncio, así que se guarda en ese momento o se pierde;
- en anuncios de Estados de WhatsApp no viene `ctwa_clid`, pero sí el ID del anuncio;
- trae el ID del **anuncio**, no el de la campaña.

### Otros caminos hasta una conversación

| Camino                          | Cómo se conserva el origen                                                                       |
| ------------------------------- | ------------------------------------------------------------------------------------------------ |
| Chat o voz web, en la misma app | La conexión lleva el ID de la visita                                                             |
| Botón de la página a Telegram   | Un código en el enlace (`?start=…`), que el usuario no tiene que escribir                        |
| Botón de la página a WhatsApp   | Solo cabe en el texto del mensaje, a la vista: Wabot da el código y **la app decide** si lo pone |
| Llamada                         | Un número por campaña: la app dice a qué campaña pertenece cada canal conectado                  |

### Avisarle a Google y a Meta que hubo una venta

Sirve para que sus anuncios busquen más personas como esa. Va en una fase posterior, pero **lo que necesita se guarda desde la primera**, porque un ID de clic que no se guardó no se recupera:

|           | Google Ads                                                                                             | Meta Ads                                                                                      |
| --------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| Por dónde | Data Manager API. La vía anterior está cerrada a integraciones nuevas desde el 2026-06-15              | Conversions API                                                                               |
| Qué lleva | ID de clic, fecha con zona horaria, acción de conversión, valor, moneda, ID único                      | `fbc` (armado con `fbclid` y la hora en que se vio), fecha, URL y navegador completo          |
| Plazo     | La ventana de la conversión: 30 días por defecto, 90 máximo                                            | La venta se envía en los 7 días siguientes. Un evento más viejo hace rechazar todo el envío   |
| WhatsApp  | —                                                                                                      | `ctwa_clid` y la cuenta de WhatsApp, con permisos avanzados de Meta. Meta no quita duplicados |
| Acceso    | OAuth o cuenta de servicio. El permiso es sensible: una app pública pasa por la verificación de Google | Un token de la cuenta                                                                         |

- Los envíos van por los trabajos de Wabot (`@command`), con reintentos e ID único.
- Las credenciales se guardan selladas, como las demás llaves, y nunca pasan por el chat.
- El navegador completo se guarda solo en el lead, y solo si la app enciende el envío a Meta.
- Google recibe un dato sobre el permiso del usuario (`adUserData`). Wabot envía el que diga la app; si no dice nada, no lo inventa.
- Mientras tanto, la consulta de conversiones trae el ID de clic y la fecha, y se puede exportar.

## 8. Los referer

### Cómo los usa hoy el framework (revisado)

| Dónde                                                         | Hoy                                                                          | Cambio                            |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------- | --------------------------------- |
| Páginas normales                                              | Sin regla propia: la del navegador. A otros sitios solo les llega el dominio | Ninguno                           |
| `SensitivePageGuard`, páginas de MCP Teams, enlaces de subida | `no-referrer`: no sale nada                                                  | Ninguno. Protege tokens en la URL |
| Protección de las acciones                                    | `Sec-Fetch-Site` y `Origin`, no el referer                                   | Ninguno                           |
| Saber de dónde vino alguien                                   | No se lee en ninguna parte                                                   | Este diseño                       |

### Qué llega de verdad (medido en Chrome)

| Situación                         | Referer                                          | Qué hace el diseño                                                   |
| --------------------------------- | ------------------------------------------------ | -------------------------------------------------------------------- |
| Enlace desde otro sitio           | Solo el dominio, sin la página ni la búsqueda    | Guarda el dominio                                                    |
| Cambio de página sin recarga      | No cambia: sigue el del principio                | Lo lee una sola vez, al llegar                                       |
| Segunda página, con recarga       | La URL completa de la anterior, del mismo sitio  | No es un origen nuevo. Toma de ahí la campaña y descarta lo demás    |
| `/?gclid=…` que redirige a `/es`  | El dominio se conserva, **la campaña se pierde** | El servidor anota la campaña al redirigir, sin cambiar la dirección  |
| Volver de una pasarela de pago    | La pasarela                                      | No cambia el origen: la visita ya estaba en curso                    |
| Venir de una página sensible      | Vacío                                            | No cuenta como "directo": la visita ya estaba en curso               |
| Formulario en una página sensible | Vacío                                            | Esa página no lleva el script: se reconoce por la cookie o la huella |

Dos consecuencias:

- **La redirección** es el caso más traicionero: una portada que manda a `/es` borra todas las campañas y nadie lo nota. Wabot **no cambia la dirección que escribió el desarrollador**: agregarle parámetros dejaría en un ciclo sin fin a una página que redirige para limpiarlos, y rompería una dirección firmada. En su lugar, el servidor anota la campaña al redirigir y la une a la visita que llega a ese destino segundos después, con la huella del día; ese origen queda `probable`. Si el desarrollador quiere certeza, lo pide en esa redirección: `redirect('/es', { keepCampaign: true })`. Y lo mejor es que el anuncio apunte directo a `/es`.
- **La pasarela de pago** es un error conocido de GA4, que obliga a mantener una lista de dominios excluidos. Aquí un referer externo solo cuenta al empezar una visita, así que no hace falta la lista. Solo si la persona tarda más de 30 minutos en volver empieza una visita nueva, y ahí la pasarela sí quedaría como origen: para ese caso la app puede declarar dominios que se ignoran (`ignoreReferrers`).

Muchas apps no mandan referer (WhatsApp, correo, varias aplicaciones). Lo que se comparte por ahí aparece como directo, salvo que el enlace lleve `utm`. Wabot trae una función para armar esos enlaces, y no cambia por su cuenta los que escribe la app o el bot.

## 9. Qué se guarda

Cuatro repositorios del framework, en el esquema `wabot`, que funcionan también en memoria:

| Repositorio    | Qué tiene                                                    | Cuánto dura                       |
| -------------- | ------------------------------------------------------------ | --------------------------------- |
| Eventos        | Visitas, clics y acciones, uno por uno                       | `keepDays`                        |
| Resumen diario | Totales por página, origen, campaña, país y dispositivo      | Hasta que la app los borre        |
| Conversiones   | Leads y ventas: `ref`, datos propios, primer y último origen | Hasta que la app los borre        |
| Claves del día | Lo que hace la huella irrepetible de un día a otro           | Un día. Compartida entre procesos |

- Las conversiones van aparte para que la campaña de un lead **no se pierda** al borrar el detalle.
- Los eventos se escriben por lotes, sin hacer esperar a nadie. Si el proceso muere se pierden los últimos segundos. Las conversiones se escriben en el momento.
- Con huella diaria, los visitantes de un mes son la suma de los de cada día: quien entra tres días cuenta tres veces. La consulta lo dice, no lo esconde.
- El país sale de la zona horaria del navegador. Es aproximado y no usa bases de datos de IP.

**Qué se guarda de un clic:** el `data-track`; si no hay, el destino del enlace o el `id` del botón. El texto visible solo en páginas sin middlewares, porque en una privada puede decir "Llamar a Ana Pérez".

**Páginas sensibles:** las de `SensitivePageGuard` no se miden. La app puede encenderlas una por una con `analytics: true`.

## 10. Consultas

Un servicio, `Analytics`, con rango de fechas, zona horaria y filtros por los datos propios:

| Consulta                   | Responde                                                        |
| -------------------------- | --------------------------------------------------------------- |
| `visits`                   | Visitas y visitantes por día, página, país o dispositivo        |
| `origins`, `campaigns`     | De dónde vienen, y **cuántos leads y ventas dejó cada campaña** |
| `clicks`, `actions`        | Qué se usa más                                                  |
| `conversions`              | La lista, con origen, certeza e ID de clic                      |
| `originOf(ref)`            | La campaña de un lead                                           |
| `journey(userId)`          | El recorrido de un usuario                                      |
| `exportUser`, `deleteUser` | Todo lo de un usuario                                           |
| `deleteRef`                | Borra un lead por su `ref`                                      |
| `conversionsCsv`           | La lista como archivo                                           |

Las campañas separan lo `exact` de lo `probable`. El costo de los anuncios no está: eso lo sabe Google o Meta.

## 11. Seguridad

- El punto que recibe eventos solo acepta peticiones de la misma página (`isSameOriginRequest`), con tamaño y frecuencia limitados. El límite por IP es amplio, porque muchos teléfonos comparten una.
- Los textos que llegan del enlace (`utm_campaign`) los escribe cualquiera: se limita su largo y se guardan como texto. La exportación evita que una hoja de cálculo los ejecute como fórmula.
- El script es un archivo del mismo dominio: las páginas con `csp` no cambian nada.
- **`WABOT_TRUST_PROXY`**: detrás de un proxy y sin esta variable, todos los visitantes tienen la misma IP y se cuentan mal. Si llega `X-Forwarded-For` y no está puesta, sale un aviso técnico en el log, una vez.

## 12. La skill

Explica **qué hace la medición**: qué se registra, qué no, dónde queda, cuánto dura; cómo se enciende, se apaga, se excluye una página, se agregan datos, se consulta, se exporta y se borra; qué escribe cada nivel de `remember` en el navegador.

No dice si hay que avisar, ni con qué texto, cuándo o dónde. Tampoco cómo se ve un panel. Y lleva una regla para el agente:

> Encender la medición no autoriza a cambiar la interfaz. No agregues avisos, textos ni pantallas por esto. Dile al desarrollador qué se va a registrar y deja que decida.

La obligación legal de informar, donde exista, es de la app.

## 13. Fases y decisiones

1. **Medir y atribuir.** Visitas, páginas, clics, acciones, datos propios; origen con Google, Meta, `utm` y referer; leads y ventas con `ref`; los tres niveles de memoria; consultas y skill.
2. **Conversaciones.** `referral` de WhatsApp, chat y voz web, código de Telegram, número por campaña.
3. **Avisar a Google y Meta** de las conversiones.
4. **Google Analytics, Clarity y el Pixel de Meta** poniendo solo el ID. La app elige si cargan al entrar o cuando ella lo indique.

Cada fase sirve sola. Ninguna cambia lo que ya existe, así que no retrasan la 3.0.

**Aprobadas el 2027-01-01:**

| #   | Propuesta                                                                                                                 | Por qué                                                                                                             |
| --- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| 1   | `remember: 'none'` por defecto, con el origen marcado `exact` o `probable`                                                | Nada en el navegador sin que la app lo pida, y sin presentar una suposición como certeza                            |
| 2   | `redirect()` no se toca: el servidor anota la campaña, y `keepCampaign` la conserva en la URL si el desarrollador lo pide | Sin esto se pierden en silencio, y cambiar la URL por defecto puede causar ciclos o romper enlaces firmados         |
| 3   | Una visita que solo trae `fbclid` se muestra como "Facebook o Instagram, sin confirmar si fue anuncio"                    | Facebook lo agrega también a publicaciones normales: contarla como anuncio le daría al anuncio visitas que no trajo |
| 4   | Un referer externo no cambia una visita en curso                                                                          | Evita culpar a la pasarela de pago                                                                                  |
| 5   | El texto de un botón se guarda solo en páginas públicas                                                                   | Puede tener datos personales                                                                                        |
| 6   | Las conversiones no se borran con el detalle                                                                              | La campaña de un lead importa meses después                                                                         |

**Fuera de este diseño:** grabar sesiones, mapas de calor, los formularios que viven dentro de Facebook o Google (no hay visita que medir), repartir una venta entre varias campañas, y traer el costo de los anuncios.

**Por comprobar todavía:** un anuncio real de cada plataforma; si Kapso entrega `referral`; los límites de Safari a las cookies.

## 14. Fuentes

- Google: [ID de clic](https://support.google.com/google-ads/answer/9744275), [cómo se sube](https://support.google.com/google-ads/answer/7012522), [`gbraid` y `wbraid`](https://support.google.com/google-ads/answer/10417364), [parámetros ValueTrack](https://support.google.com/google-ads/answer/6305348), [cierre de la vía anterior](https://developers.google.com/google-ads/api/docs/conversions/upload-offline), [Data Manager](https://developers.google.com/data-manager/api/devguides/events/google-ads/offline/send-events), [ventanas de conversión](https://support.google.com/google-ads/answer/3123169), [canales de GA4](https://support.google.com/analytics/answer/9756891), [atribución](https://support.google.com/analytics/answer/10596866), [referencias no deseadas](https://support.google.com/analytics/answer/10327750).
- Meta: [`fbc` y `fbclid`](https://developers.facebook.com/docs/marketing-api/conversions-api/parameters/fbp-and-fbc), [eventos del servidor](https://developers.facebook.com/docs/marketing-api/conversions-api/parameters/server-event), [mensajería](https://developers.facebook.com/docs/marketing-api/conversions-api/business-messaging), [`referral` de WhatsApp](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/text).
- De terceros: [`fbclid` en enlaces normales](https://help.siteimprove.com/support/solutions/articles/80000724294-how-to-identify-paid-vs-organic-facebook-traffic), [parámetros de Meta](https://www.terminusapp.com/blog/meta-facebook-ads-utm-tracking-2026/), [qué quita Safari](https://usefathom.com/blog/ios17-link-tracking-protection).
- Navegadores: [Referrer-Policy](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Referrer-Policy), [Chrome en Android](https://chromium.org/updates/ua-reduction). Huella diaria: [Plausible](https://plausible.io/data-policy).

## 15. Lo que cambió al construir la fase 1

**Medido** en un Mac, con Postgres 19 local y la configuración por defecto:

| Qué                                               | Resultado                         |
| ------------------------------------------------- | --------------------------------- |
| Peso del script                                   | 5,2 kB; 1,9 kB comprimido         |
| Visitas nuevas por segundo, 20 a la vez           | Entre 166 y 777                   |
| Registrar una página, con 1,5 millones de eventos | 2 ms; 1 de cada 100 pasa de 11 ms |
| Un informe de 30 días, con 10.000 visitas diarias | Entre 0,5 y 3,5 s                 |
| Espacio de una visita con tres páginas y un clic  | Unos 2 kB                         |

**Diferencias con lo aprobado:**

- Una visita empieza solo al ver una página. Un clic o una acción sueltos nunca empiezan una.
- El resumen de un día se escribe cuando se va a borrar su detalle, no cada noche. Los informes juntan los dos. Por eso los filtros (`where`, `page`) solo llegan hasta `keepDays`.
- Todo lo que se guarda con `record()` es una conversión, con o sin `ref`, y no se borra solo.
- En páginas con middlewares se guarda la ruta (`/pedidos/:id`), no la dirección real, para que no queden IDs de nadie.
- `record` acepta `{ userId }`, para un webhook o un cron. Dentro de una acción, `visitorData()` solo ve lo que dejaron los middlewares de esa misma ruta.
- Bajar el nivel de un visitante por debajo del que usa la app deja una cookie con la palabra `none` o `visit`, sin ningún ID. Sin eso, la página siguiente lo volvería a recordar.
- `autoStart: false` mide solo tras `startVisits()`, y dura hasta cargar otra página. Con esa opción no se busca a nadie por su huella.
- Un lead enviado antes de que la página sepa su visita (quien toca el botón apenas llega del anuncio, con mala señal) toma la campaña de la dirección de la página que lo envía, que el navegador manda con la petición. Queda `exact`. Salió de las pruebas en Chrome: sin esto se perdía en silencio.
- Se reconocen además `gad_source` y `gad_campaignid`, que Google agrega solo y dan el ID de la campaña sin plantilla ([fuente](https://support.google.com/google-ads/answer/16193746)).
- No se cuentan los robots que se identifican. Un iPad cuenta como computador. Sin base de datos quedan los últimos 10.000 eventos.
