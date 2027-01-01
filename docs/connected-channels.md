# Canales conectables — Diseño

> Estado: **fase 0 en `fix/channel-foundations`; fase 1 construida en `feat/connected-channels`; falta probarla con Telegram y Kapso reales; fase 3a (herramientas elegibles) en `feat/selectable-tools`.** Fecha: 2026-12-31.
> Cómo se usa: skills `wabot-connected-channels` y `wabot-user-assistants`. Aquí queda el porqué.
> Base: `4ddb1bc` (2.1.0). Lo marcado "probado" se comprobó ejecutando el framework construido.

## 1. Objetivo

Que un usuario de la app conecte su propio canal (su bot de Telegram, su número de WhatsApp) sin
tocar código ni redesplegar, y que para el desarrollador ofrecerlo sea casi gratis.

Hoy `@telegram({ botToken })` fija tres cosas a la vez: el **tipo** de canal (código), su
**configuración** (datos) y su **arranque** (al iniciar la app). Este diseño las separa.

## 2. Principios

1. **El usuario configura y combina lo que el desarrollador expone; nunca agrega código.** El
   desarrollador declara qué se puede conectar y a qué método llega. Lo que no declaró no existe
   para el usuario.
2. **El framework hace el trabajo pesado:** guardar, cifrar, validar, comprobar las credenciales,
   recibir, arrancar, detener y decir el estado. El desarrollador escribe la declaración y sus
   páginas.
3. **Repositorio del framework**, como `ApiKeyRepository`: en memoria sin base de datos, Postgres
   con `DATABASE_URL`, y `metadata` para enlazarlo con los datos de la app.
4. **La app decide quién.** El framework no sabe de usuarios, equipos ni planes: la app llama al
   servicio después de comprobar sus permisos. No hace falta multi-tenancy.
5. **Sin UI del framework.** Da el esquema del formulario; la página es del desarrollador.
6. **Un canal mal configurado solo se afecta a sí mismo.** Nunca tumba la app ni a otro canal.

| Quién         | Hace                                                                                     |
| ------------- | ---------------------------------------------------------------------------------------- |
| Desarrollador | Declara los tipos permitidos y los datos fijos; decide quién puede conectar; la página   |
| Usuario       | Elige un tipo de los permitidos y da sus credenciales; pausa, cambia o quita sus canales |
| Framework     | Todo lo demás                                                                            |

## 3. Lo que escribe el desarrollador

**Declarar qué se puede conectar.** Los tipos son valores que exporta cada integración, como
`login: [passkey()]` en MCP Teams: así la entrada raíz sigue sin cargar ningún SDK.

```ts
import { telegramChannel } from '@wabot-dev/framework/telegram'

@chatController()
export class SupportController {
  constructor(@chatBot(AssistantMindset) private bot: ChatBot) {}

  @connectable({
    name: 'support', // identificador estable: se guarda en cada registro
    channels: [
      telegramChannel(),
      kapsoChannel({ apiKey: str`kapso.api_key` }), // lo fija la app: el usuario ni lo ve
    ],
  })
  async onMessage(ctx: IReceivedMessage) {
    await this.bot.sendMessage(ctx.message, (reply) => ctx.reply(reply))
  }
}
```

Un dato que fija el desarrollador desaparece del esquema del usuario, y si el usuario lo envía se
rechaza. `@connectable` convive con `@telegram`, `@cmd` y los demás en el mismo método.

**Ofrecerlo**, desde su controlador REST, su página o su herramienta:

```ts
constructor(private channels: ConnectedChannels, private repo: ConnectedChannelRepository) {}

this.channels.options('support') // [{ kind, title, schema }]: para pintar el formulario

await this.channels.connect({
  to: 'support',
  kind: 'telegram',
  name: 'Bot de ventas',
  config: { botToken },
  metadata: { teamId, assistantId },
})

await this.repo.findByMetadata({ teamId })
await this.channels.configure(id, { botToken: nuevo })
await this.channels.pause(id)
await this.channels.resume(id)
await this.channels.remove(id)
await this.channels.send(connection, { text: '…' }) // escribir sin que haya un mensaje antes
```

**Usarlo en el mindset.** `describe()` y `models()` ya pueden leer de la base en cada mensaje
(probado); solo falta saber por cuál canal entró:

```ts
@mindset({ tools: [OrderTools] })
export class AssistantMindset implements IMindset {
  constructor(
    private current: CurrentChannel, // `channel` es undefined si entró por un canal fijo
    private assistants: AssistantRepository, // de la app
  ) {}

  async describe() {
    const id = this.current.require().metadata.assistantId
    return (await this.assistants.findOrThrow(id)).toDescription()
  }
}
```

## 4. Modelo de datos

`ConnectedChannelRepository`: esquema `wabot`, tabla `connected_channel`, con
`@query` `findOneByKey`, `findOneByKindAndExternalId` y `findByReceivesAt`, y `@queryExtension`
`findByMetadata` y `countByOrigin` (para los avisos del arranque).

| Campo           | Qué es                                                                            |
| --------------- | --------------------------------------------------------------------------------- |
| `to`            | El `name` del `@connectable`                                                      |
| `kind`          | `telegram`, `kapso`…                                                              |
| `name`          | Cómo lo llama el usuario                                                          |
| `key`           | Aleatoria. Va en la URL del webhook y es el contexto del cifrado                  |
| `config`        | Los datos del usuario que no son secretos. Nunca lo fijado en el código           |
| `secrets`       | Los campos `@isSecret`, cada uno sellado con `Secrets` para esa `key` y ese campo |
| `webhookSecret` | Aleatorio y sellado: con él prueba el proveedor que es él quien llama             |
| `receivesAt`    | El dominio con el que se activó, o `polling`                                      |
| `externalId`    | La cuenta real (id del bot, número): impide conectarla dos veces                  |
| `label`         | Cómo la llama el proveedor (`@ventas_bot`)                                        |
| `status`        | `active`, `paused` o `failing`, con `lastError` y `failingSince`                  |
| `metadata`      | Los enlaces de la app, como en `ApiKey`                                           |

`key` existe porque `create()` asigna el id y rechaza uno puesto antes, y tanto el webhook como el
cifrado lo necesitan antes de guardar.

## 5. Tipos de canal

Cada integración exporta el suyo, y el desarrollador puede escribir los propios:

```ts
interface IChannelKind<C> {
  kind: string // estable: se guarda en el registro
  title: string
  config: IConstructor<C>
  fixed?: { [K in keyof C]?: unknown } // lo que fija la app
  verify(config: C): Promise<{ externalId: string; label: string }>
  activate?(channel: IActiveChannel<C>): Promise<void> // p. ej. setWebhook
  deactivate?(channel: IActiveChannel<C>): Promise<void>
  receive(channel: IActiveChannel<C>, request: IChannelRequest): Promise<IInboundMessage[]>
  poll?(channel: IActiveChannel<C>, receive): { connect; disconnect } // desarrollo, sin URL pública
  send(channel: IActiveChannel<C>, to: IChatConnection, message: IChatMessage): Promise<void>
}
```

Un tipo solo habla con el proveedor. Lo lento (descargar un archivo) va en `IInboundMessage.message`
como función, que corre después de responderle.

La configuración es una clase con validadores, igual que los argumentos de una herramienta, y de ahí
sale el esquema con `buildModelSchema`:

```ts
export class TelegramConnectConfig {
  @isSecret()
  @description('El token que te da @BotFather')
  botToken!: Secret
}
```

`@isSecret()` es nuevo: recibe texto y entrega un `Secret`, se guarda sellado y en el esquema sale
como `format: 'password'`. Solo vale en un campo directo de la clase: anidado no se podría sellar.

## 6. Flujos

**Conectar:** el tipo está declarado en `to` → validar → `verify()` → la cuenta no está conectada →
sellar y crear → `activate()`. Si `verify()` falla no se guarda nada y el usuario recibe el motivo.
Si falla `activate()`, queda en `failing` con el motivo y se reintenta con `resume`.

**Recibir:** una sola ruta fija, `POST /_channels/:kind/:key`. Busca el registro en cada petición,
sin caché, como el miembro en MCP Teams: pausar o cambiar un token aplica en el siguiente mensaje
y en todas las instancias, sin bus de cambios. Comprueba la firma del proveedor, responde 200 y
procesa después, para que un turno largo no provoque reintentos. Los repetidos se descartan con
`idempotencyKey`, con el id del canal delante porque el `update_id` de Telegram es propio de cada
bot. Un apagado normal espera a que terminen los turnos en curso; solo se pierde un mensaje si el proceso muere de golpe tras responder.

**Telegram:** con `WABOT_PUBLIC_URL` en https usa webhook, con `secret_token`. Sin ella
(desarrollo) usa polling, como hoy.

**Kapso:** con la API key se crea y se borra el webhook del número, con un secreto propio por canal;
el usuario no copia ninguna URL. Con una `apiKey` de la app, el id del número no prueba de quién es:
comprobarlo es de la app.

**Cambio de dominio:** un canal recibe en `receivesAt`. Si la app arranca en otra dirección solo
avisa, y `resume(id)` lo mueve. Nunca se mueven solos: una copia de desarrollo con la base de
producción se quedaría con los canales de todos.

**Pausar** no quita el webhook: lo que llega se responde y se ignora, y al reanudar no aparecen
mensajes viejos.

**Fallos en marcha:** si el proveedor rechaza las credenciales (`ChannelRejectedError`), el canal pasa
a `failing`, y vuelve a `active` con el siguiente envío que salga bien. Una caída del proveedor no
cambia el estado. También pasa a `failing` si lo guardado no abre porque se perdió la llave:
`configure` lo recupera. Nunca llega a
`unhandledRejection`, que termina el proceso.

**Si el desarrollador quita un tipo o un `@connectable`:** los registros quedan, no reciben, y el
arranque lo avisa con cuántos hay.

## 7. Identidad de los chats

`IChatConnection` gana `channelId?`. Sin él, quien escribe a dos bots comparte conversación y
memoria entre ambos (probado).

- Los canales fijos no lo llevan y sus chats actuales no cambian. Dos `@telegram` en una misma app
  podrán separarse con `@telegram({ botToken, channelId: 'ventas' })`.
- `findByConnection` en Postgres usa `@>`, y una búsqueda sin `channelId` también encontraría chats
  que sí lo tienen. La consulta debe exigir que falte.
- También cambian `hasConnection`, `removeConnection` y la llave de bloqueo de `ChatResolver`.

## 8. Seguridad

| Riesgo                                   | Mitigación                                                                                                      |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Token legible en la base o en los logs   | Sellado con `Secrets`, contexto `key`; en memoria es un `Secret`. `connect` exige `WABOT_SECRETS_KEY`           |
| Token en el chat con un agente           | La skill lo pide en una página de la app (`elicitUrl`), como los remitentes de correo del CRM                   |
| Mensajes falsos al webhook               | Firma o secreto obligatorios, propios de cada canal                                                             |
| Un usuario usa algo que no se le ofreció | Solo tipos declarados en ese `@connectable`; los datos fijos no se pueden sobrescribir                          |
| Un usuario toca el canal de otro         | Es de la app: comprobar `metadata` antes de llamar. La skill lo muestra en el ejemplo                           |
| Desarrollar con el token de producción   | El polling borra el webhook y deja mudo al bot real: la skill pide un bot aparte, y nunca se hace en producción |

## 9. La misma regla en lo demás

| Pieza             | Declara el desarrollador                   | Elige el usuario       | Se guarda en                       |
| ----------------- | ------------------------------------------ | ---------------------- | ---------------------------------- |
| Canales           | `@connectable({ channels })`               | Tipo y credenciales    | `wabot.connected_channel`          |
| Mindsets, agentes | La clase y las herramientas elegibles      | Textos y herramientas  | Tablas de la app: la forma es suya |
| Herramientas      | Qué fuentes acepta (HTTP, un servidor MCP) | URL y credenciales     | Repositorio del framework          |
| Llaves de LLM     | Qué proveedores acepta                     | Su llave               | Repositorio del framework          |
| Horarios          | Qué comandos se pueden programar           | Cuándo y con qué datos | `wabot.cron_job` (ya existe)       |

Cada una tendrá su propio diseño. Aquí solo se fija la regla. El de mindsets y agentes está en §9.1.

### 9.1 Mindsets y agentes que crean los usuarios

Una clase `@mindset` o `@agent` sirve a muchos registros: `describe()` ya leía de la base, y faltaba
que el registro eligiera también las herramientas.

- **`optionalTools` y `optionalAgents` están apagados** hasta que `enabledTools()` da su nombre. Lo que
  va en `tools` y `agents` sigue siempre encendido: ninguna app actual cambia.
- **El usuario elige por nombre de función**, no por clase: el nombre ya es el identificador estable de
  la herramienta, y el de una clase puede cambiar al empaquetar.
- **Apagado es que no corre**, no solo que el modelo no lo ve: `callFunction` lo rechaza.
- **Un nombre que ya no existe se ignora** con un aviso: quitar una herramienta no puede dejar mudos a
  los asistentes que la usaban.
- **Los nombres repetidos fallan al crear el mindset**, aunque estén apagados. Si no, el error saldría
  el día que un usuario enciende la segunda.
- **Tener `enabledTools()` sin nada opcional es un error**, y al revés también: lo primero dejaría
  encendido lo que el usuario cree apagado.
- **El registro es de la app**, a diferencia de los canales: su forma (textos, idioma, plan) es del
  producto, y no guarda secretos que el framework deba sellar.
- **Un agente creado por un usuario** se arma con `AgentFactory.for(X).registerInstance(Registro, r)`.
  No va en `agents`, que se fija en el código: el asistente lo consulta con una herramienta.

## 10. Fases

| Fase | Contenido                                                                                                                                                                              |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | Arreglos que sirven aun sin esto: ver abajo                                                                                                                                            |
| 1    | `@connectable`, `ConnectedChannels`, el repositorio, `CurrentChannel`, `@isSecret`; Telegram y Kapso; `createConnectedChannelsHarness` en `/testing`; skill `wabot-connected-channels` |
| 2    | Wasender, HubSpot, WhatsApp Cloud API, Slack y chat web. Varios piden que el usuario copie la URL y el secreto del webhook: hay que poder mostrárselos                                 |
| 3a   | Herramientas y agentes elegibles por mindset y agente; `ToolCatalog`; skill `wabot-user-assistants` (§9.1)                                                                             |
| 3b   | Herramientas HTTP y servidores MCP que conecta el usuario. Falta su diseño                                                                                                             |
| 4    | Horarios creados por usuarios. Las llaves de LLM pasan a `managed-voice-agents.md`, que va antes que la 3b                                                                             |

Fase 0:

1. Un token inválido de Telegram termina el proceso (probado: código de salida 1). `connect()` podrá
   devolver una promesa y su fallo se registra. Slack tiene el mismo patrón (leído, sin probar).
2. `channelId` en `IChatConnection` (§7).
3. Kapso ignora `phone_number_id`: dos números en la ruta por defecto llegan al primero, y sigue
   respondiendo tras `disconnect()` (probado). Además espera al bot antes de responder, y
   Kapso reenvía a los 10 s: ahora responde primero y descarta los repetidos.
   `@wasender` y `@hubspot` hacen lo mismo. Además HubSpot rechazaba todo mensaje real: firma la URL
   completa y su evento solo trae ids, así que ahora el canal lee el mensaje de su API.
4. `@mindset({ cache })` guarda por clase: un mindset que lee de la base responde con la persona de
   otro (probado). Hace falta una llave de caché que dé el mindset.
5. `TwilioAccountRegistry.register` conserva el token viejo de una cuenta (probado).
6. `@whatsApp` está en la skill pero no se exporta, y su receptor lanza `Not Implemented`.

## 11. Decisiones

Cerradas el 2026-12-30:

1. **Quién decide qué se conecta:** el desarrollador. El usuario configura y combina, no agrega
   código.
2. **Dónde se guardan los canales:** en un repositorio del framework, como las API keys.
3. **Nombres:** `@connectable`, `ConnectedChannels`, `ConnectedChannel`, `CurrentChannel`.
4. **Telegram en producción:** solo webhook; exige `WABOT_PUBLIC_URL`. Se descartó el polling: una
   sola instancia tendría que atender todos los bots, y habría que elegir otra si cae. En desarrollo
   sigue el polling.
5. **Canales fijos:** sus chats conservan la identidad que tienen, y `channelId` opcional separa dos
   bots. Se descartó separarlos por defecto: dejaría sin historial las conversaciones actuales.
