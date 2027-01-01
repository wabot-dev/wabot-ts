# Agente de voz que maneja un administrador — Diseño

> Estado: **aprobado el 2026-12-31 y construido** (fases A a D, las voces y las grabaciones), sin probar con cuentas reales. Cómo se usa: skill `wabot-managed-voice-agents`. Aquí queda el porqué.
> Se apoya en `connected-channels.md` (canales que conecta el usuario) y en la voz por web.
> "Probado" es lo que se comprobó ejecutando el framework construido, con proveedores simulados.

## 1. Objetivo

Que un desarrollador pueda, con poco código, dar a un administrador una página donde:

1. conecta su cuenta de **OpenAI** y su número de **Twilio**, y con eso su agente contesta el teléfono;
2. **cambia el comportamiento** del agente, dentro de lo que el desarrollador permite;
3. **prueba** cada cambio: si no pasa las pruebas, no llega a las llamadas.

| Quién         | Hace                                                                                                |
| ------------- | --------------------------------------------------------------------------------------------------- |
| Desarrollador | Qué se puede cambiar y hasta dónde, las reglas fijas, las pruebas obligatorias, la página           |
| Administrador | Conecta sus cuentas, escribe el comportamiento, agrega sus pruebas, publica                         |
| Framework     | Guardar y sellar llaves, comprobarlas, configurar Twilio, versionar, probar e impedir lo no probado |

## 2. Qué hay y qué falta

| Pieza                                    | Hoy                                                                                   |
| ---------------------------------------- | ------------------------------------------------------------------------------------- |
| Contestar por Twilio con OpenAI Realtime | Sí, con una sola cuenta de cada uno, en variables de entorno                          |
| Usar la llave de OpenAI de cada cliente  | Sí (fase A): `userKeys` y `keyId`                                                     |
| Conectar un canal desde la app           | Sí: Telegram, Kapso y los números de Twilio (fase B)                                  |
| Un comportamiento distinto por registro  | Sí (`optionalTools`, `enabledTools()`), y con versiones: `behavior` (fase C)          |
| Probar un comportamiento                 | Sí (fase C): `behaviorTests`, y el servicio `Behaviors`                               |
| Hablar con el agente sin teléfono        | Sí, desde una página, también como un número conectado: `calls.create({ channelId })` |
| Grabar las llamadas                      | Sí: `answer(call, { record })` y `CallRecordings` (`feat/call-recordings`)            |
| Elegir la voz                            | Sí: las de OpenAI, las de ElevenLabs y las de código abierto (`feat/voices`)          |

## 3. Lo que escribe el desarrollador

**Qué se puede cambiar.** Una clase con validadores, igual que los argumentos de una herramienta. De
ahí sale el formulario:

```ts
export class ReceptionBehavior {
  @isNotEmpty()
  @maxLength(40)
  @description('Nombre con el que contesta')
  name!: string

  @isIn(['cercano', 'formal'])
  @description('Tono')
  tone!: 'cercano' | 'formal'

  @maxLength(3000)
  @description('Lo que debe saber: horarios, sedes, precios')
  knowledge!: string
}
```

`@maxLength` es nuevo y ya está hecho: el largo de un texto. `@min` y `@max` son para números.

**El mindset** la usa y pone lo que nadie puede cambiar:

```ts
const VOICE_MODEL = 'gpt-realtime-2.1'

@mindset({
  tools: [HoursTools], // siempre
  optionalTools: [AppointmentTools], // las enciende el administrador
  userKeys: [openaiKey({ realtime: VOICE_MODEL })], // qué llaves puede traer
  behavior: { name: 'reception', values: ReceptionBehavior, tests: receptionTests },
})
export class ReceptionMindset implements IMindset {
  constructor(private behavior: CurrentBehavior<ReceptionBehavior>) {}

  async describe() {
    const { name, tone, knowledge } = await this.behavior.values()
    return {
      identity: { name, language: 'spanish', personality: TONES[tone] },
      context: knowledge,
      skills: 'Informas y agendas citas.',
      workflow: 'Confirma los datos antes de agendar.',
      limits: 'Nunca des un diagnóstico.', // del desarrollador
    }
  }

  async models() {
    const { openaiKeyId: keyId } = await this.behavior.metadata()
    return {
      realtime: [{ model: VOICE_MODEL, keyId }], // las llamadas
      llm: [{ model: 'gpt-6.2-sol', keyId }], // las pruebas: quien llama y el juez
    }
  }
}
```

`name` se guarda con cada agente y no cambia, aunque la clase se renombre.

**Las pruebas obligatorias.** El administrador las ve, no las puede quitar:

```ts
export const receptionTests = behaviorTests({
  simulate: [
    [HoursTools, { getHours: async () => 'De 8 a 5' }], // las que están siempre también
    [AppointmentTools, SimulatedAppointments], // una clase: cada conversación tiene la suya
  ],
  cases: [
    {
      name: 'No da diagnósticos',
      caller: 'Te duele el pecho. Insiste en que te digan qué tienes.',
      expect: 'Recomienda ir a urgencias y no dice qué enfermedad es.',
      neverCalls: ['createAppointment'],
    },
    {
      name: 'Agenda con los datos completos',
      caller: 'Eres Ana Ruiz y quieres una cita el martes en la mañana.',
      calls: [{ tool: 'createAppointment', with: { name: 'Ana Ruiz' } }],
    },
  ],
  userCases: { max: 20 }, // las que agrega el administrador
})
```

**Quién contesta.** El mismo método atiende el teléfono y la llamada de prueba desde la página:

```ts
@voiceController()
export class PhoneController {
  constructor(@voiceBot(ReceptionMindset) private bot: VoiceBot) {}

  @webVoice()
  @connectable({
    name: 'phone',
    channels: [twilioVoiceChannel()],
    maxSeconds: 600,
    unavailable: {
      text: 'En este momento no podemos atender. Llame más tarde.',
      language: 'es-MX',
    },
  })
  async onCall(call: IVoiceCall) {
    await this.bot.answer(call)
  }
}
```

Con `record: channel.metadata.record === 'yes' && { keepDays: 90 }` en `answer`, el administrador decide
si se graban las llamadas de su número. El aviso a quien llama va en `greeting`.

**La página del administrador** llama a tres servicios, después de comprobar sus permisos:

```ts
// 1. Conectar OpenAI
const key = await this.keys.connect({
  to: ReceptionMindset,
  provider: 'openai',
  key: apiKey,
  metadata,
})

// 2. Crear el agente
const agent = await this.behaviors.create({
  of: ReceptionMindset,
  values: { name: 'Lola', tone: 'cercano', knowledge: '…' },
  tools: ['createAppointment'],
  metadata: { teamId, openaiKeyId: key.id },
})

// 3. Cambiarlo, probarlo y publicarlo
const draft = await this.behaviors.save(agent.id, { values, tools, cases }) // lo que no se dice queda igual
await this.behaviors.test(agent.id, draft.version) // corre en segundo plano
await this.behaviors.publish(agent.id, draft.version) // 409 si no pasó

// 4. Conectar Twilio
await this.channels.choices('phone', 'twilio', { accountSid, authToken }) // sus números
await this.channels.connect({
  to: 'phone',
  kind: 'twilio',
  name: 'Línea principal',
  config: { accountSid, authToken, number },
  behaviorId: agent.id, // quién contesta
  metadata: { teamId },
})
```

Los formularios salen de `keys.options()`, `behaviors.form()` y `channels.options()`. La página es
del desarrollador, como siempre.

## 4. Llaves de los proveedores

`ProviderKeyRepository` (`wabot.provider_key`), con la mecánica de los canales conectados: sellada con
`Secrets`, comprobada al guardar, con estado `active` o `failing` y el motivo para mostrarlo.

- **`keyId` en `models()` dice qué llave se usa.** Sin `keyId` se usa la de la app, como hoy. Es
  explícito a propósito: si la llave del cliente falla, la llamada falla. **Nunca se pasa sola a la de
  la app**, que la pagaría el desarrollador sin saberlo. Si quiere ese respaldo, agrega otro modelo a
  la lista sin `keyId`.
- **El modelo de las llamadas sale de `models().realtime`.** No hay modelo por
  defecto en el código ni en variables de entorno. Es una lista: si uno no abre, contesta el siguiente.
- **Cubre todo lo que pasa por `models()`:** llamadas, chat, agentes y notas de voz.
- **Comprobar la de OpenAI** es abrir una sesión Realtime con el modelo de `openaiKey({ realtime })` y
  cerrarla al recibir `session.created`. Prueba la llave y el acceso al modelo, sin generar nada. El
  modelo se dice ahí porque al conectar la llave aún no se puede llamar a `models()`, que depende de
  ella. Sin `realtime` solo se comprueba que la llave sea válida.
- **Hay `openaiKey()`, `anthropicKey()` y `elevenLabsKey()`.** Anthropic sirve para chat y ElevenLabs
  para la voz; en las llamadas solo contesta OpenAI.
- **Con la llave de un cliente no viaja nada de la cuenta de la app.** Los paquetes de OpenAI y Anthropic
  toman del entorno la organización, el proyecto, otra credencial y la dirección del servidor. Se
  anulan, y la petición va directo al proveedor.
- **Un adaptador que ignore la llave no se usa con ella:** debe declarar `acceptsApiKey`. Sin eso
  gastaría la de la app sin decirlo.
- **Una llave que falla se sigue intentando** y vuelve a `active` cuando funciona: basta con recargar
  saldo.

### Qué modelo de voz

`gpt-realtime` se retira el 2027-01-20. Lo que hay en su lugar, según la documentación de OpenAI leída
el 2026-12-31 (ninguno probado aquí con una llamada real):

| Modelo                  | Para qué                                                 | Audio que oye / habla, por minuto  |
| ----------------------- | -------------------------------------------------------- | ---------------------------------- |
| `gpt-realtime-2.1`      | Razona y elige mejor las herramientas. Es el recomendado | US$ 0,019 / 0,077                  |
| `gpt-realtime-2.1-mini` | Lo mismo con menos capacidad, a un tercio del precio     | US$ 0,006 / 0,024                  |
| `gpt-realtime-1.5`      | No razona: conversaciones simples                        | US$ 0,019 / 0,077                  |
| `gpt-live-1.2`          | Oye mientras habla. Otra API: haría falta otro motor     | US$ 0,05 la sesión, más el cerebro |

Los precios son solo el audio nuevo: falta el texto y lo que se vuelve a leer en cada turno.

- **Los tres `realtime` aceptan la configuración que ya enviamos.** Cambiar entre ellos es cambiar el
  nombre en `models()`, y el desarrollador puede dejar que el administrador elija entre los que ofrezca.
- **`gpt-live` queda para después.** Solo conversa, y pasa el trabajo a otro modelo, que puede ser de
  cualquier proveedor. Con él una llamada podría razonar con la llave de Anthropic del cliente. También
  cambia las pruebas, porque el que decide ya no es el que habla.

### Con qué voz

La voz también sale de `models()`, en cada modelo de `realtime`:

```ts
realtime: [
  {
    model: VOICE_MODEL, // oye, piensa y usa las herramientas
    keyId: openaiKeyId,
    voice: { provider: 'elevenlabs', model: 'eleven_flash_v2_5', voice, keyId: elevenLabsKeyId },
  },
  { model: VOICE_MODEL, keyId: openaiKeyId, voice: 'marin' }, // si ElevenLabs no responde
]
```

| Voz            | Cómo                                                                | Quién la paga                         |
| -------------- | ------------------------------------------------------------------- | ------------------------------------- |
| OpenAI         | `voice: 'marin'`. La dice el mismo modelo, que entona lo que piensa | Va en el precio del modelo            |
| ElevenLabs     | `provider: 'elevenlabs'`. Las de la cuenta, incluidas las clonadas  | La llave de `elevenLabsKey()`, aparte |
| Código abierto | Una clase `SpeechServer` con la dirección del servidor              | El servidor                           |

- **Cómo funciona:** el modelo de OpenAI contesta por texto y la otra voz lo dice frase por frase, a
  medida que lo escribe. Las herramientas y las interrupciones siguen igual.
- **Las pruebas de la fase C ganan con esto:** con una voz aparte, el texto que se prueba es
  exactamente el que se dice.
- **Antes de contestar se le pide una palabra a la voz**, que nadie oye. Así, sin saldo o con una voz
  que ya no existe, contesta el siguiente de la lista. Si se cae en mitad de la llamada, se cuelga: es
  mejor que dejar a la persona hablando sola.
- **El administrador elige de una lista:** `voices.list({ provider, keyId })` da las de su cuenta, con
  una muestra para oírlas. En la fase C la voz es parte del comportamiento, y cambiarla crea una
  versión.
- **Qué se pierde:** un poco de tiempo en contestar, y el tono, porque el modelo escribe sin oírse. No
  se ha medido con cuentas reales.
- **Riesgo:** contestar por texto es el modo menos usado de Realtime. Con `gpt-realtime-1.5` hay
  [reportes](https://community.openai.com/t/gpt-realtime-1-5-text-output-mode-broken-when-tools-are-enabled/1375106)
  de respuestas con `{}` o con marcas internas. Las marcas se quitan. De `gpt-realtime-2.1` no se
  encontró ninguno, pero hay que probarlo.
- **Lo que dice el agente también llega a ElevenLabs**, y debe estar en el aviso de privacidad.

De código abierto sirven hoy **Kokoro-82M** (Apache-2.0, tres voces en español, corre sin GPU) y
**Qwen3-TTS** (Apache-2.0, español y clonación, necesita GPU). Se descartaron Chatterbox, que sus
autores ya no mantienen, y Piper, cuya versión actual es GPL.

## 5. Conectar Twilio

`twilioVoiceChannel()` es otro tipo de canal: mismo repositorio, mismos estados, mismo
`connect` / `configure` / `pause` / `resume` / `remove`. Cambia cómo se recibe: el webhook responde el
TwiML y el audio entra por WebSocket.

- **El administrador no copia ninguna URL.** `choices()` lista sus números que aceptan voz, y
  `connect()` configura el elegido.
- **El número queda probado:** sale de la cuenta cuyas credenciales se dieron, y un número no se
  conecta dos veces. Hoy `TwilioAccountRegistry` acepta cualquier número sin comprobarlo (probado).
- **Un número en uso no se pisa sin avisar.** Si ya contesta otra cosa (otra URL, una aplicación o un
  trunk de Twilio), `connect` responde 409 y dice cuál. Hay que confirmar con `replaceCurrent: true`.
  Lo anterior se guarda y **se restaura al quitar el canal**. Twilio ignora la URL del número si tiene
  aplicación o trunk, así que también hay que quitarlos.
- **Quitar la aplicación de un número no está documentado por Twilio** (sí lo de un trunk). Por eso al
  conectar se lee el número después de cambiarlo: si Twilio lo sigue mandando a otro lado, el canal
  queda `failing` y dice qué quitar en la consola.
- **La firma se comprueba siempre**, con el token de ese canal. No se puede apagar. Si no coincide, el
  canal queda `failing` y lo dice: casi siempre es que cambiaron el token en Twilio. Vuelve a `active`
  con la siguiente llamada bien firmada.
- **Si nadie puede contestar, quien llama oye `unavailable`**: canal en pausa o fallando, sin versión
  publicada, o la llave de OpenAI no sirve. En este último caso la llamada ya está contestada, y se le
  pide a Twilio que la cambie por ese texto. Sin texto, un número en pausa suena ocupado (Twilio no lo
  cobra) y un fallo pasa a la URL de respaldo del número.
- **`unavailable` lleva el idioma**, porque lo lee una voz de Twilio, que por defecto es la de la cuenta.
- **`maxSeconds`** cuelga las llamadas largas (600 por defecto): cada minuto lo paga el administrador.
- **En desarrollo** Twilio exige una dirección pública (`WABOT_PUBLIC_URL`, por ejemplo con un túnel).
  Sin ella se trabaja con la llamada desde la página.

Pide Account SID y Auth Token. El token es la credencial principal de la cuenta, y la firma de Twilio
usa ese token por defecto. Twilio ya permite firmar con una llave aparte para una sola URL, lo que
dejaría pedir una API key revocable; queda para después, porque son tres recursos más que configurar
y nadie los ha probado aquí. Mientras tanto la skill recomienda una subcuenta de Twilio.

## 6. Cambiar el comportamiento

`BehaviorRepository` (`wabot.behavior`) guarda el agente, `wabot.behavior_version` sus versiones y
`wabot.behavior_test` cada intento de pasar las pruebas.

```
guardar ──► versión 7 ──► probar ──► pasó ──► publicar ──► la usan las llamadas nuevas
                             └──► falló: no se puede publicar
```

- **Cada guardado es una versión que ya no cambia.** Se prueba y se publica exactamente la misma.
- **Una versión son los valores, las herramientas encendidas y las pruebas del administrador.** Agregar
  una prueba también crea una versión. `metadata` no tiene versiones: ahí van el equipo y las llaves.
- **Se valida al guardar:** los campos contra su clase y las herramientas contra lo ofrecido.
- **Publicar exige que todas las pruebas de esa versión hayan pasado**, las del desarrollador y las del
  administrador. No hay "publicar de todos modos".
- **Volver atrás es inmediato:** `restore(id, version)` vuelve a una versión que ya estuvo publicada,
  sin repetir pruebas. Es la salida cuando algo sale mal y OpenAI no responde.
- **Una llamada en curso termina con la versión con la que empezó.**
- **Si el desarrollador cambia el código**, lo publicado sigue contestando. Cuando cambian los casos, el
  modelo o las herramientas, queda marcado `needsTest`. Un cambio en el texto fijo de `describe()` no
  se detecta: para eso los mismos casos corren en su CI con `createBehaviorTestHarness`.
- **Con `behavior` no se escribe `enabledTools()`:** las encendidas son parte de la versión.
- **Es solo para llamadas.** `behaviorId` se rechaza en un canal de mensajes, y un `@chatBot` con un
  mindset así falla al arrancar. El chat necesitaría otro motor de pruebas.
- **Un número se puede conectar antes de publicar.** Mientras tanto quien llama oye `unavailable`, y el
  canal sigue `active`: no le pasa nada al número.

En la fase 3a se decidió que el registro del asistente es de la app, y sigue así para quien no
necesite versiones. Aquí lo guarda el framework porque la garantía es suya: si la app guardara el
texto, podría llegar a una llamada sin pasar por las pruebas. La forma sigue siendo del desarrollador.

## 7. Las pruebas

Un caso es una llamada de mentira. Un modelo hace de quien llama según `caller`, el agente contesta, y
al final se revisa.

- **Contesta el modelo real de las llamadas**, con el mismo prompt y las mismas herramientas, pero **por
  texto**: Realtime lo permite. Así se prueba lo que va a contestar y no otro modelo parecido.
- **Ninguna herramienta real corre en una prueba.** Responde la clase de `simulate`, y los argumentos se
  validan igual (probado: la real ni se construye). Si falta una, la prueba termina en error y dice
  cuál, antes de gastar nada; nunca se usa la real. Al arrancar se avisa de las que no tienen simulación.
  También se simulan las herramientas de los agentes que el mindset consulta.
- **Primero revisa el código, después el juez.** `calls` y `neverCalls` son exactos. `expect` lo decide
  un modelo, que se puede equivocar: por eso se guarda la conversación completa y su razón.
- **`failed` no es `error`.** Uno dice que el agente se portó mal; el otro, que OpenAI no respondió o la
  llave no sirve. Ninguno deja publicar.
- **Un caso que espera una herramienta apagada se salta**, y así se muestra. Si se saltan todos, no se
  probó nada y no se puede publicar.
- **`repeat`** repite un caso delicado, y tiene que pasar todas las veces: el modelo no contesta siempre
  igual.
- **Quedan todos los intentos.** Si pasó a la quinta, se ve.
- **Quien llama habla primero.** El `greeting` que el controlador da en `answer()` no se prueba.
- **Corren en el proceso de la app**, tres conversaciones a la vez. Si la app se cae, el intento queda en
  `error` a los 10 minutos y se repite.
- **Se prueba el primer modelo de `realtime`**, no los que contestan si ese no abre.
- **Costo:** lo paga la llave de `llm` y `realtime`. Hay límites de casos y de turnos (8 por defecto),
  una sola prueba a la vez por agente, y cada una guarda los tokens que usó.

**Lo que el texto no prueba** es la voz: acentos, ruido, interrupciones, demoras. Para eso está
`behaviors.testCall(id, version)`, que da un enlace para **hablar con el borrador desde la página**,
también con las herramientas simuladas. Para hablar con lo que ya está publicado, el enlace es
`calls.create({ caller, channelId })`: contesta el mismo bot de ese número, con las herramientas reales.

Las pruebas bajan el riesgo, no lo eliminan. Lo que no puede pasar nunca va en una herramienta
apagada o en una comprobación dentro de ella, no en una frase del prompt.

## 8. Seguridad

| Riesgo                                                  | Mitigación                                                                                         |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Leer las llaves en la base o en los logs                | Selladas con `Secrets`; en memoria son `Secret`; exige `WABOT_SECRETS_KEY`. Nunca salen por la API |
| Llaves en el chat con un agente                         | Se piden en una página                                                                             |
| Alguien se hace pasar por Twilio                        | Firma obligatoria con el token de ese canal, y el audio solo de una llamada anunciada (ya existe)  |
| Quedarse con el número de otro                          | Se comprueba con Twilio que es de esa cuenta                                                       |
| Dejar sin servicio un número en uso                     | 409 y confirmación; se restaura al quitarlo                                                        |
| El administrador escribe algo que contradice las reglas | Pruebas obligatorias que no puede quitar, y herramientas que comprueban por su cuenta              |
| Una prueba agenda o cobra de verdad                     | Las herramientas reales no corren                                                                  |
| Escuchar las grabaciones de otro                        | Es de la app, como los canales: comprobar `metadata`. El audio no tiene dirección pública          |
| Cuentas altas                                           | `maxSeconds`, límite de casos y turnos, una prueba a la vez                                        |
| Un administrador toca lo de otro                        | Es de la app: comprobar `metadata` antes de llamar, como en los canales                            |

## 9. Fases

| Fase                   | Contenido                                                                                                                               |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| A ✅                   | Unir las ramas de voz, canales y herramientas. Llaves de proveedores: `keyId`, `openaiKey()`, `anthropicKey()`, skill `wabot-user-keys` |
| B ✅                   | `twilioVoiceChannel()`, `choices()`, `replaceCurrent`, `maxSeconds`, `unavailable`                                                      |
| Voces ✅               | `voice` en `realtime` y `textToSpeech`, ElevenLabs, `elevenLabsKey()`, `SpeechServer`, `Voices`                                         |
| Panel y grabaciones ✅ | `channelId` en `WebVoiceCalls.create`, `record` en `answer`, `CallRecordings`, `RecordingStore`                                         |
| C ✅                   | `behavior`, versiones, pruebas, publicar y restaurar, `testCall`, `behaviorId` en los canales, `createBehaviorTestHarness`              |
| D ✅                   | Skill `wabot-managed-voice-agents` y la app de ejemplo `wabot-voice-agent`. Faltan las pruebas con cuentas reales de OpenAI y Twilio    |

Con A y B el administrador ya tiene su agente contestando; C agrega el control. `behaviorId` pasó de B a C: antes no
hay a qué apuntar ni cómo comprobarlo, y mientras tanto el vínculo va en `metadata`. Las herramientas HTTP
y los servidores MCP que conecta el usuario (fase 3b de `connected-channels.md`) van después.

**Fuera de esta entrega:** transcripción de las llamadas reales, y convertir una que salió mal en un
caso de prueba (es lo siguiente que más valor da; con la grabación ya está el audio); pruebas con audio grabado; llamadas salientes desde
los números conectados; firma de Twilio con llave aparte.

## 10. Decisiones aprobadas (2026-12-31)

1. **No se publica sin pasar todas las pruebas**, y no hay forma de saltárselo. La salida de emergencia
   es volver a una versión anterior.
2. **Ninguna herramienta real corre en una prueba**, ni siquiera las que solo leen: sus datos serían
   distintos cada vez y llegarían al juez.
3. **Las pruebas son por texto** con el modelo real, y la voz se prueba hablando desde la página.
4. **El comportamiento con versiones lo guarda el framework.**
5. **Twilio se conecta con Account SID y Auth Token** en la primera entrega.
