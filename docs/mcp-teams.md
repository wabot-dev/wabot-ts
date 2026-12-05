# MCP Teams — Diseño

> Estado: **fase 1 (passkeys) en `feat/mcp-server` (`1e3976d`, `98e679c`), validada con claude.ai y
> Claude Code; sin publicar.** Lo que pidió el CRM de prueba (directorio, permisos, zona horaria)
> está en `767bf23`. La autenticación gestionada de Claude Enterprise (paso 3) sigue en espera.
> Código en `src/addon/mcp-teams` (subpaths `@wabot-dev/framework/mcp-teams` y `/mcp-teams/client`);
> documentación para apps en la skill `wabot-mcp-teams`. Diferencias con este diseño: ver §16.
> Fecha: 2026-11-28.
> Base: rama `feat/mcp-server` (`ab7fca0`) — servidor MCP 2026-07-28 validado con Claude Code y
> claude.ai (OAuth con Keycloak, herramientas, formularios, widgets, notificaciones).

## 1. Objetivo

Que un miembro de una organización construya con su agente de código un MCP para la organización,
lo despliegue y **comparta el acceso** con sus compañeros, que se conectan desde **el agente que
usen** y quedan identificados con un rol:

1. **Construir y desplegar.** El constructor crea el MCP con wabot y lo despliega.
2. **Ser dueño.** En el primer arranque, sin miembros, el servidor deja un enlace de dueño de un
   solo uso. El constructor lo abre, registra su passkey (o entra con Google, Microsoft…) y queda
   como `owner`.
3. **Conectar su agente.** Agrega la URL del MCP a su agente; el agente hace OAuth contra wabot y
   el token lleva su identidad y su rol.
4. **Invitar desde el propio MCP.** Le pide a su agente "invita a ana@acme.com como editora": una
   herramienta de administración devuelve un enlace de invitación.
5. **El compañero se une.** Abre el enlace y entra con la cuenta de la organización, o crea su
   passkey y le pasa al admin el código que le muestra la página para que confirme que es él.
   Luego recibe las instrucciones para conectar su agente. Al conectarlo, ya tiene
   sesión: solo ve "Permitir a Cursor acceder a Acme como ana (editora)".
6. **Crecer.** El constructor agrega herramientas con sus permisos, o servidores nuevos, y
   redespliega. Cada miembro ve solo las herramientas que su rol en ese servidor permite.

Las organizaciones con Google Workspace, Microsoft 365, GitHub, Okta… aprovechan su identidad:
el proveedor valida quién es la persona (entra con la cuenta de la empresa, y solo con ella) y
corta el acceso cuando la empresa da de baja la cuenta. Los roles dentro del MCP no tienen que ver
con lo que la persona hace en la organización: los da un admin.

## 2. Principios

1. **Opcional y aislado.** Un MCP normal no paga nada: ni dependencias, ni endpoints, ni tablas,
   ni documentación extra. MCP Teams vive en su propio subpath, se activa por servidor con su
   propio decorador y el núcleo de MCP nunca lo importa.
2. **wabot es el servidor de autorización para los agentes.** Los agentes siempre hacen OAuth
   contra wabot. Google, Microsoft, GitHub, Okta y las passkeys son **formas de iniciar sesión**,
   no servidores de autorización: Google, por ejemplo, no soporta registro de clientes ni el
   parámetro `resource` que exige MCP. Así la identidad y los roles son los mismos sin importar el
   agente ni cómo entró la persona. Los proveedores solo validan la identidad: no deciden roles
   (ni por grupos ni por teams de la organización).
3. **El framework no trae UI.** Es dueño de los endpoints de protocolo y de las decisiones de
   seguridad; las páginas (unirse, iniciar sesión, consentimiento, errores) son `@uiController`
   del desarrollador. Es el modelo de Ory Hydra: el servidor OAuth sin interfaz, la app de login y
   consentimiento de cada quien.
4. **Una persona, varias identidades.** Cada miembro tiene un email y un rol en cada servidor al
   que tiene acceso, y puede tener vinculadas una passkey, una cuenta de Google, una de GitHub…
   Una identidad nueva se vincula cuando la persona prueba en la misma sesión una que ya tiene, o
   cuando el proveedor verifica el email de un miembro cuyo email ya verificó otro proveedor.
5. **El rol se consulta en cada petición.** Cambiar un rol o dar de baja a alguien aplica en la
   siguiente llamada, no cuando expire su token.
6. **Nada de criptografía propia.** WebAuthn, OIDC y firmas con librerías probadas.

## 3. Dónde encaja

Cada servidor MCP elige cómo se protege, y una app puede mezclar servidores:

| Opción                                              | Para quién                                                    | Estado   |
| --------------------------------------------------- | ------------------------------------------------------------- | -------- |
| Sin autenticación                                   | Herramientas públicas                                         | existe   |
| Middlewares (`@jwtGuard`, `@apiKeyGuard`, propios)  | Apps que ya tienen sus usuarios                               | existe   |
| `oauth: true` (servidor de recursos)                | Organizaciones con su propio servidor (Keycloak, Entra, Okta) | existe   |
| **MCP Teams** (wabot como servidor de autorización) | El flujo "construyo y comparto"                               | este doc |

La skill `wabot-mcp` no cambia; solo menciona en una línea que existe MCP Teams.

## 4. Nombres y empaquetado

| Pieza                      | Nombre                                        |
| -------------------------- | --------------------------------------------- |
| Subpath                    | `@wabot-dev/framework/mcp-teams`              |
| Activarlo en un servidor   | `@mcpTeam({ login, roles })`                  |
| Miembro en una herramienta | `McpTeammate` (inyectable)                    |
| Servicio para las páginas  | `McpTeam` (inyectable)                        |
| Marcar una página          | `@mcpTeamPage('join')`                        |
| Ayudante de navegador      | `@wabot-dev/framework/mcp-teams/client`       |
| Skill                      | `wabot-mcp-teams`                             |
| Variables de entorno       | `MCP_TEAMS_*` (llave de firma y credenciales) |
| Tablas                     | esquema `wabot`, prefijo `team_`              |

Dependencias, según las reglas del repo:

- `@simplewebauthn/server` (verificar passkeys): **peer opcional**, solo la carga el subpath
  `mcp-teams`. `src/entryPoints.unit.test.ts` ya impide que la entrada raíz la cargue.
- `@simplewebauthn/browser` (la ceremonia en el navegador): peer opcional del subpath `client`, que
  se empaqueta en las islas del desarrollador.
- `openid-client` (Google, Microsoft, Slack y OIDC genérico): **peer opcional**, solo la carga el
  subpath `mcp-teams`, y solo hace falta instalarla si algún servidor usa una de esas fuentes. Va
  en `INTEGRATION_SDKS` de `src/entryPoints.unit.test.ts` junto a `@simplewebauthn/server`.

**Punto de extensión en el núcleo.** El núcleo de MCP define una interfaz de autorización que el
runtime consulta al registrar cada servidor. `@mcpTeam` registra su implementación en un
metadata store; si un servidor no tiene ninguna, todo sigue como hoy. La implementación de MCP
Teams aporta:

- la configuración del servidor de recursos que ya existe (`McpOAuth`): `authorizationServers` =
  el emisor propio, `verifyToken` local (sin pedirse su propio JWKS por HTTP) y `authInfo` con el
  miembro;
- el montaje de sus endpoints en el mismo `ExpressProvider` que usan MCP, REST y la UI;
- el filtrado de `tools/list` por los permisos del miembro (ya existe para `@mcpScopes` en las
  llamadas; falta ocultar en la lista).

## 5. API propuesta

No hay objeto de equipo: hay uno solo por app y nace de los servidores que usan `@mcpTeam`. Cada
`@mcpTeam` define lo de su servidor: cómo se entra, qué roles hay y quién recibe cuál.

```ts
// src/OrdersMcpServer.ts: the company's Google Workspace and GitHub org
import { github, google, mcpTeam } from '@wabot-dev/framework/mcp-teams'

@mcpServer({ name: 'pedidos', tools: [OrdersTools] })
@mcpTeam({
  login: [
    google({ domains: ['acme.com'] }), // only acme.com Workspace accounts can sign in here
    github({ org: 'acme' }), // only members of the acme org can sign in here
  ],
  roles: { lector: ['read'], editor: ['read', 'write', 'cancel'] },
})
export class OrdersMcpServer {}

@tools()
export class OrdersTools {
  constructor(
    private teammate: McpTeammate,
    private orders: OrderRepository,
  ) {}

  @description('List the orders of my region')
  @mcpScopes('read')
  async listOrders() {
    // Data-level rules are the developer's: the framework says who and which role.
    return this.orders.findByRegion(this.teammate.attributes.region)
  }
}
```

```ts
// src/BillingMcpServer.ts: passkeys only, so invitation only
@mcpServer({ name: 'facturacion', tools: [BillingTools] })
@mcpTeam({
  login: [passkey()],
  roles: { lector: ['read'], contador: ['read', 'refund'] },
})
export class BillingMcpServer {}
```

Las credenciales de cada proveedor van en el entorno, una app OAuth por proveedor para toda la app
(la URL de vuelta es una sola). Si un servidor usa una fuente sin sus credenciales, la app no
arranca:

```bash
MCP_TEAMS_GOOGLE_CLIENT_ID=…
MCP_TEAMS_GOOGLE_CLIENT_SECRET=…
MCP_TEAMS_GITHUB_CLIENT_ID=…
MCP_TEAMS_GITHUB_CLIENT_SECRET=…
```

Las páginas son del desarrollador; `@mcpTeamPage` le dice al framework cuál es cuál:

```tsx
// src/membership/AccessController.tsx — the developer's page
@uiController({ path: '/acceso' })
export class AccessController {
  constructor(private team: McpTeam) {}

  // The framework's /authorize sends the browser here with ?request=…
  @view({ path: 'permitir', title: 'Permitir acceso' })
  @mcpTeamPage('consent')
  async consent(input: AuthorizationRequestDto) {
    const request = await this.team.authorizationRequest(input.request)
    return (
      <ConsentPage client={request.client} teammate={request.teammate} scopes={request.scopes} />
    )
  }

  @action()
  approve(input: AuthorizationRequestDto) {
    return this.team.approve(input.request) // → redirect to the agent with code, state and iss
  }

  @action()
  deny(input: AuthorizationRequestDto) {
    return this.team.deny(input.request)
  }
}
```

- **Un equipo por app.** Todos los servidores con `@mcpTeam` comparten el mismo equipo: mismos
  miembros, invitaciones, owner y admins, y un solo emisor. No tiene nombre ni configuración
  propia: con uno solo no hay a quién distinguir, y el texto que ve la gente lo ponen las páginas.
- **Cómo se entra es de cada servidor.** Uno puede aceptar solo la organización en Google y otro
  solo passkeys (§8, "Conexión de un agente").
- **`@mcpTeam` exige `name` explícito en `@mcpServer`.** Los roles se guardan con ese nombre, y el
  valor por defecto (el nombre de la clase) cambiaría al renombrar la clase.
- **`McpTeammate`** expone `id`, `email`, `role` (su rol en el servidor que atiende la llamada),
  `teamRole` (`owner`, `admin` o ninguno), `permissions`, `identities` y `attributes` (datos
  propios que el desarrollador guarda por miembro).

## 6. Endpoints del framework

Todos bajo el prefijo fijo `/_teams`, en el origen público de la app, que es también el emisor
(`iss`): `MCP_TEAMS_URL`, sin ruta (por ejemplo `https://mcp.acme.com`). No se deduce del header
`Host`, que se puede falsificar; en desarrollo vale `http://localhost:<puerto>` y en producción es
obligatoria. El `resource` de cada servidor es ese origen más su `path`.

| Endpoint                                      | Qué hace                                                                                                                                         |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/.well-known/oauth-protected-resource/<mcp>` | Ya existe: ahora apunta al emisor propio                                                                                                         |
| `/.well-known/oauth-authorization-server`     | Metadata RFC 8414, en la raíz porque el emisor no tiene ruta                                                                                     |
| `GET /_teams/authorize`                       | Valida cliente, `redirect_uri`, PKCE y `resource`; manda el navegador a la página de login (con las fuentes de ese servidor) o de consentimiento |
| `POST /_teams/token`                          | `authorization_code` (+ PKCE) y `refresh_token` con rotación                                                                                     |
| `POST /_teams/register`                       | Registro dinámico (DCR) de clientes públicos                                                                                                     |
| `GET /_teams/jwks`                            | Llaves públicas de los tokens                                                                                                                    |
| `POST /_teams/revoke`                         | Revocación RFC 7009                                                                                                                              |
| `/_teams/passkey/*`                           | Opciones y verificación de la ceremonia (los llama el ayudante desde una isla)                                                                   |
| `/_teams/callback/<fuente>`                   | Vuelta de Google, Microsoft, GitHub…                                                                                                             |

La metadata publica lo que piden los clientes MCP y Claude:

- `code_challenge_methods_supported: ["S256"]`: sin esto, los clientes MCP rechazan el servidor.
- `token_endpoint_auth_methods_supported: ["none"]` y `client_id_metadata_document_supported:
true`, para que Claude se identifique con su Client ID Metadata Document en vez de registrarse.
- `registration_endpoint`, para los clientes que solo saben DCR.
- `authorization_response_iss_parameter_supported: true`, con `iss` en cada redirect (RFC 9207).

**Clientes.** Se aceptan dos formas, como Claude Code (DCR) y claude.ai (Client ID Metadata
Document) ya mostraron:

- **Client ID Metadata Document:** el `client_id` es una URL `https`. El framework la descarga sin
  seguir redirects, con límite de tamaño y de tiempo y sin IPs privadas (SSRF), la cachea según sus
  headers y exige que el `redirect_uri` coincida exacto con el documento.
- **DCR:** solo clientes públicos, con `redirect_uri` `https` o de loopback (cualquier puerto en
  `localhost` y `127.0.0.1`), y con límite de registros por IP.

**Tokens de acceso.** JWT ES256 firmados con `MCP_TEAMS_SIGNING_KEY` (el `kid` es la huella de la llave, RFC 7638): `aud` = el `resource` del MCP,
`sub` = id del miembro, `scope` = permisos de su rol en ese servidor ∩ lo pedido, `client_id`,
`role`. Vida corta (15 min) con refresh token rotativo, que vence tras 30 días sin uso: si un
refresh token se reutiliza, se revoca toda su familia. Al validar, el servidor de recursos
verifica la firma localmente **y** consulta el miembro (activo, rol actual en ese servidor), sin
caché. Como cada token es de un solo servidor, el de `pedidos` no sirve en `facturacion`.

## 7. Modelo de datos

Repositorios del framework en el esquema `wabot`, como `JwtRefreshTokenRepository`: en memoria sin
base de datos (desarrollo) y en Postgres con `DATABASE_URL`. Se registran al importar el subpath.

| Tabla                | Contenido                                                                                                                                            |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `team_member`        | id, email, cómo se comprobó (proveedor o admin), nombre, rol del equipo (`owner`, `admin` o ninguno), estado (activo/removido), `attributes`, fechas |
| `team_member_role`   | miembro, servidor (`name` de `@mcpServer`), rol, asignado por, fecha                                                                                 |
| `team_identity`      | miembro, fuente (`passkey`, `google`, `github`…), id estable en la fuente, datos de la fuente, último login                                          |
| `team_passkey`       | miembro, credential id, llave pública, contador, transports, nombre del dispositivo                                                                  |
| `team_invitation`    | hash del token, email y nombre de la persona, rol por servidor, creada por, expira, usada por/cuándo, revocada                                       |
| `team_join_request`  | registros con passkey pendientes: invitación, credencial, hash del código, dispositivo, fecha, estado (pendiente, confirmado, vencido)               |
| `team_client`        | clientes registrados por DCR y caché de Client ID Metadata Documents                                                                                 |
| `team_authorization` | peticiones de `/authorize` pendientes (minutos) y códigos de un solo uso (60 s), con PKCE                                                            |
| `team_grant`         | consentimientos dados (miembro + cliente + servidor + permisos), para no volver a preguntar                                                          |
| `team_refresh_token` | hash, familia, cliente, miembro, servidor, último uso, expiración, revocado                                                                          |

Todas las acciones de administración y los inicios de sesión quedan en la auditoría que ya existe
(`@repository({ audit })`).

## 8. Flujos

**Primer arranque.** Si el equipo no tiene `owner`, el servidor genera un enlace de dueño de un solo
uso (expira en 24 h; uno nuevo en cada arranque mientras no haya dueño) y lo escribe en los logs. El
agente que desplegó lo lee y se lo pasa al constructor. El enlace acepta cualquier fuente de
cualquier servidor. Con `MCP_TEAMS_OWNER_EMAIL`, el enlace solo
sirve a quien demuestre ese email con una fuente que lo verifique (Google, Microsoft, GitHub).

**Invitación.** `inviteTeammate(email, name?, roles)` crea la invitación (token aleatorio, se
guarda solo su hash) para una persona concreta, con un rol en uno o varios servidores (por
defecto, el servidor desde el que se pide), y devuelve el enlace a la página
`@mcpTeamPage('join')` con `?token=…`. La página de unirse llama a `team.invitation(token)`
(persona, roles por servidor, vencimiento y las fuentes de esos servidores), hace el login con una
fuente o la ceremonia de passkey, y llama a `team.completeJoin(token)`. Cómo se comprueba que es
la persona invitada depende de la fuente:

- **Con un proveedor (Google, Microsoft, GitHub…):** la cuenta tiene que traer el email de la
  invitación, verificado por el proveedor. Si coincide, entra; si no, la invitación no sirve.
- **Con passkey:** una passkey no prueba quién es la persona, así que confirma el admin.
  1. `completeJoin` deja el registro pendiente y devuelve un código corto (por ejemplo
     `K7P-4QX`). La página lo muestra con "pásale este código a tu admin".
  2. La persona se lo pasa al admin por un canal donde el admin sabe que es ella: en persona, por
     llamada, por el chat de la empresa.
  3. El admin le pide a su agente "confirma a Ana con K7P-4QX". `confirmTeammate` muestra a quién
     se invitó, el dispositivo de la passkey y cuándo se registró, y pide confirmación.
  4. La página de la persona (que consulta `team.joinStatus(token)`) pasa sola a las opciones de
     conexión.

Si el enlace se filtra y otra persona se registra, recibe un código que no puede hacer llegar al
admin como si fuera la persona invitada. El código lo escribe el admin, no quien se registra, así
que no se puede adivinar probando; basta con que sea corto para dictarlo. La invitación sigue
abierta hasta que el admin confirma un registro, así que un registro ajeno tampoco la quema: la
persona invitada se registra igual y el admin confirma el suyo. Los registros sin confirmar vencen
con la invitación, con un límite de intentos por invitación. Puede confirmar cualquier admin o el
owner. Sin correo de por medio: el framework no depende de un proveedor de email.

**Conexión de un agente.**

1. El agente llama al MCP sin token y recibe `401` con la metadata (ya existe).
2. Registro (DCR) o Client ID Metadata Document.
3. `GET /_teams/authorize` valida todo y guarda la petición. Si no hay sesión, o la sesión no viene
   de una de las fuentes de ese servidor, manda a la página de login con esas fuentes; si hay, a la
   de consentimiento. Si ya hay un consentimiento para ese cliente, ese servidor y esos permisos,
   aprueba directo. Si la persona no tiene rol en ese servidor (y no es `owner` ni `admin`),
   termina en la página de error con "sin acceso a este servidor".
4. La página de consentimiento muestra el cliente y a dónde vuelve; `team.approve()` emite el
   código y redirige al agente con `code`, `state` e `iss`.
5. `POST /_teams/token` entrega access y refresh token.

**Fuentes por servidor.** La sesión del navegador recuerda con qué fuentes entró la persona. Si
Ana entró a `pedidos` con Google y conecta `facturacion`, que solo acepta passkeys, tiene que
usar su passkey. Tener rol en un servidor no basta: también hay que poder entrar como ese
servidor exige.

**Vincular identidades.** Una identidad nueva se suma a un miembro de dos formas:

- **En la misma sesión:** Ana tiene sesión con su passkey y en ese navegador entra con Google; como
  probó las dos, se vinculan.
- **Por email verificado de los dos lados:** el proveedor verifica el email y el email del miembro
  ya lo había verificado otro proveedor.

El email que escribió un admin en la invitación está confirmado por el admin, no verificado: por sí
solo no vincula una cuenta de Google a una Ana que entró con passkey. Hace falta la misma sesión.

**Nadie entra sin invitación.** No hay rol por defecto ni roles por grupo: a un miembro lo agrega
un admin con `inviteTeammate`, que exige un rol en al menos un servidor. La regla de pertenencia de
una fuente (`domains`, `tenants`, `org`) no deja entrar a nadie por sí sola: limita quién puede
iniciar sesión en ese servidor. Con `google({ domains: ['acme.com'] })`, un invitado tiene que
entrar con su cuenta de Workspace de Acme; una cuenta de `@acme.com` sin invitación termina en
"sin acceso" y no se crea el miembro.

**Cambio de rol y baja.** `setRole`, `revokeAccess` y `removeTeammate` aplican en la siguiente
petición (el rol se consulta en cada una). La baja revoca además sus refresh tokens y
consentimientos en todos los servidores.

**Baja en el proveedor.** Quien entró con una fuente externa tiene una vida máxima de sesión
(opción `maxSessionAge` de cada fuente, por defecto 24 h): pasado ese tiempo, el refresh falla y el agente vuelve a
`/authorize`, que lo manda otra vez a la fuente. Si la empresa suspendió la cuenta, ahí se corta.
Para quien entra solo con passkey, el control es la baja en el equipo, y un agente sin usar
30 días vuelve a pedir login.

**Nuevas herramientas.** Al redesplegar, los agentes conectados reciben `list_changed`. `tools/list`
ya varía por miembro (la caché es `private` cuando hay autenticación).

## 9. Fuentes de identidad

Todas cumplen el mismo contrato:

```ts
interface ITeamIdentitySource {
  readonly name: string // 'google', 'github', 'passkey'…
  /** Start the login (redirect to the provider) or the passkey ceremony. */
  begin(context: ITeamLoginContext): Promise<ITeamLoginStart>
  /** Finish it and say who the person is. */
  complete(context: ITeamLoginContext, input: unknown): Promise<ITeamIdentity>
}

interface ITeamIdentity {
  source: string
  subject: string // stable id at the source
  email?: string
  emailVerified: boolean
  belongsToOrganization: boolean // the source's rule: hd, tid, org…
  maxSessionAge?: number
}
```

| Fuente                | Protocolo                 | Puede iniciar sesión si…                                            | Id estable    |
| --------------------- | ------------------------- | ------------------------------------------------------------------- | ------------- |
| `passkey()`           | WebAuthn                  | fue invitado y el admin confirmó su registro                        | credential id |
| `google()`            | OIDC                      | `hd` está en `domains` y `email_verified` es `true`                 | `sub`         |
| `microsoft()`         | OIDC                      | `tid` es el tenant de la empresa (excluye cuentas personales)       | `oid` + `tid` |
| `github()`            | OAuth2 + API (no da OIDC) | `GET /user/memberships/orgs/{org}` está `active` (scope `read:org`) | `id` numérico |
| `slack()`             | OIDC                      | `https://slack.com/team_id` es el workspace                         | `sub`         |
| `oidc({ issuer, … })` | OIDC genérico             | el emisor es el de la organización, más un claim opcional           | `sub`         |

Reglas por proveedor:

- **Google:** no basta con que el email termine en `@acme.com`; hay que exigir `hd` y
  `email_verified`. La organización crea el cliente OAuth como **Internal** en Google Cloud: solo
  entran cuentas de su Workspace y Google no exige revisión de la app.
- **Microsoft:** el email no se usa para vincular identidades entre tenants (vulnerabilidad
  "nOAuth"); dentro del tenant restringido, el email lo administra la empresa. Por eso una
  invitación solo se acepta con Microsoft si el servidor restringe `tenants`. Se registra como app
  de un solo tenant.
- **GitHub:** se identifica por el `id` numérico (el `login` puede cambiar). Para usar una
  invitación, el email tiene que estar entre los verificados de la cuenta (`GET /user/emails`,
  scope `user:email`). Si la organización restringe las apps OAuth de terceros, un owner aprueba
  la app una vez.
- **SAML** no entra directo: casi todos esos proveedores también hablan OIDC, y si no, Keycloak hace
  de puente.

**Fuente sin regla de pertenencia.** `google()` sin `domains` (o cualquier fuente sin su regla)
acepta cualquier cuenta de ese proveedor, siempre con invitación. Sirve, por ejemplo, para un
contratista externo con Gmail.

**Credenciales.** Las fuentes externas se configuran por servidor (qué dominio, qué org), pero sus
credenciales son de la app: `MCP_TEAMS_<FUENTE>_CLIENT_ID` y `MCP_TEAMS_<FUENTE>_CLIENT_SECRET`.
Si un servidor usa una fuente sin credenciales, la app no arranca.

`google`, `microsoft`, `slack` y `oidc` son configuraciones de la misma fuente OIDC; `github` tiene
implementación propia. El desarrollador puede escribir la suya implementando el contrato.

## 10. Roles y permisos

Hay dos niveles:

- **Del equipo, fijos:** `owner` (todos los permisos en todos los servidores, más nombrar admins y
  transferir la propiedad; siempre hay exactamente uno) y `admin` (gestiona miembros, roles e
  invitaciones, salvo al dueño y a otros admins; para las herramientas de cada servidor usa su rol
  ahí, como cualquiera). Los dos pueden conectarse a cualquier servidor del equipo, aunque no
  tengan rol en él, para administrar (entrando con las fuentes de ese servidor).
- **De cada servidor:** `@mcpTeam({ roles })`, obligatorio. Cada rol es un conjunto de
  permisos de ese servidor, con el nombre que el constructor quiera.

Reglas:

- **Un rol por servidor.** Cada miembro tiene como máximo un rol en cada servidor. Sin rol en un
  servidor, no puede conectarse a él. Si un servidor necesita una combinación de permisos, se
  define un rol para ella.
- **Permisos = los scopes de `@mcpScopes`**, únicos dentro de su servidor: como el token es de un
  solo servidor, `read` en `pedidos` y `read` en `facturacion` no chocan. Una herramienta sin
  `@mcpScopes` la usa cualquiera con acceso al servidor. Las herramientas de administración
  piden `team:manage` (owner y admin).
- **Los roles los da un admin, y solo un admin.** Al agregar a alguien (invitación) o darle
  acceso a otro servidor (`setRole`) tiene que darle un rol. No hay rol por defecto ni roles por
  grupo: lo que la persona hace en su organización no cambia su rol en el MCP.
- **El rol se consulta en cada petición**, así que un cambio aplica en la siguiente llamada.
- **Autorización por datos** ("ana solo ve su región") es del desarrollador, con `McpTeammate`.

Con el ejemplo de §5:

| Persona                                                             | Entra al equipo                                        | En `pedidos` (Google, GitHub)          | En `facturacion` (passkey) |
| ------------------------------------------------------------------- | ------------------------------------------------------ | -------------------------------------- | -------------------------- |
| Lucía, Google `@acme.com`, sin invitación                           | no                                                     | —                                      | —                          |
| Sofía, GitHub de la org `acme`, invitada a `pedidos` como `editor`  | con la invitación                                      | `editor`, entrando con GitHub          | sin acceso                 |
| Ana, invitada con `{ pedidos: 'lector', facturacion: 'contador' }`  | con la invitación                                      | `lector`, entrando con Google o GitHub | `contador`, con passkey    |
| Marta, Google personal con correo `@acme.com`, invitada a `pedidos` | no: `pedidos` solo acepta cuentas de Workspace de Acme | —                                      | —                          |

## 11. Herramientas de administración

El framework las agrega a cada servidor con `@mcpTeam`; solo aparecen para `owner` y `admin`, y
funcionan igual desde cualquier servidor. Las que reciben un servidor toman por defecto el actual:

| Herramienta        | Hace                                                                                                 | Confirmación          |
| ------------------ | ---------------------------------------------------------------------------------------------------- | --------------------- |
| `inviteTeammate`   | Crea una invitación para un email, con un rol por servidor, y devuelve el enlace y las instrucciones | —                     |
| `confirmTeammate`  | Confirma un registro con passkey con el código que le pasó la persona                                | formulario sin campos |
| `listTeammates`    | Miembros con su rol en cada servidor, identidades y último acceso                                    | —                     |
| `listInvitations`  | Invitaciones abiertas y sus registros pendientes de confirmar                                        | —                     |
| `revokeInvitation` | Anula una invitación                                                                                 | formulario sin campos |
| `setRole`          | Asigna o cambia el rol de un miembro en un servidor                                                  | formulario sin campos |
| `revokeAccess`     | Le quita el rol, y con él el acceso, en un servidor                                                  | formulario sin campos |
| `removeTeammate`   | Da de baja del equipo: todos los servidores, sesiones y tokens                                       | formulario sin campos |
| `setTeamRole`      | Nombra o quita admins (solo el `owner`)                                                              | formulario sin campos |
| `listRoles`        | Roles y permisos de cada servidor                                                                    | —                     |

Las confirmaciones usan el patrón validado con Claude Code y claude.ai: un formulario sin campos
donde Aceptar es el sí. Sin soporte de formularios en el cliente, la acción no se hace y la
herramienta lo dice.

## 12. Páginas (del desarrollador)

| Página          | Recibe del framework (`McpTeam`)                                                                            | Termina con                                                                                                                          |
| --------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Unirse (`join`) | `invitation(token)`: persona, roles por servidor, vencimiento; fuentes de esos servidores                   | `completeJoin(token)`; con passkey, el código para el admin y `joinStatus(token)` hasta que confirme; luego las opciones de conexión |
| Login (`login`) | `loginRequest(request)`: fuentes del servidor, a qué cliente y a qué servidor se va a conectar              | la fuente elegida                                                                                                                    |
| Consentimiento  | `authorizationRequest(request)`: cliente (nombre, `client_id`, host de vuelta), servidor, miembro, permisos | `approve()` / `deny()`                                                                                                               |
| Error           | código y mensaje (invitación vencida, revocada, sin acceso a este servidor)                                 | —                                                                                                                                    |

- **`@mcpTeamPage('join' | 'login' | 'consent' | 'error')`** en una `@view` le dice al framework
  qué página es. El framework aplica a esas vistas y a las acciones de su controlador la sesión del
  equipo, CSRF en las acciones, `frame-ancestors 'none'` (contra clickjacking) y
  `Cache-Control: no-store`; no hay middleware que poner a mano.
- **Regla de la skill:** el consentimiento muestra **qué cliente pide acceso y a dónde vuelve**.
  Esconderlo facilita el phishing.
- **Páginas por defecto:** la skill (o una plantilla de `wabot-create`) genera `src/membership/`
  con las cuatro páginas; desde el primer día son código de la app.
- **Arranque:** si falta alguna de las cuatro `@mcpTeamPage`, o hay dos para la misma página, el
  arranque falla diciendo cuál.

**Opciones de conexión por agente** (`team.connectOptions()`), para que la página de unirse las
pinte como quiera. Trae una entrada por cada servidor al que la persona tiene acceso:

| Agente                     | Qué da el framework                                                                |
| -------------------------- | ---------------------------------------------------------------------------------- |
| Claude Code                | El comando `claude mcp add --transport http <nombre> <url>` y un prompt para pegar |
| claude.ai / Desktop        | La URL del conector                                                                |
| Cursor, VS Code            | Los enlaces de instalación ("Add to Cursor", "Install in VS Code")                 |
| Cualquier agente con OAuth | La URL                                                                             |

## 13. Seguridad

| Riesgo                                                     | Mitigación                                                                                                                                                                                                                                                |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Enlace de invitación filtrado (el agente lo ve en el chat) | Toda invitación es para un email; con un proveedor, la cuenta debe traer ese email verificado; con passkey, el admin confirma el registro con el código que le pasa la persona. Expira (7 días por defecto), es revocable y un registro ajeno no la quema |
| Enlace de dueño en los logs                                | Un solo uso, 24 h, solo mientras no haya dueño; `MCP_TEAMS_OWNER_EMAIL` para exigir un email verificado                                                                                                                                                   |
| SSRF al descargar Client ID Metadata Documents             | Solo `https`, sin redirects, sin IPs privadas, límite de tamaño y tiempo                                                                                                                                                                                  |
| Abuso del registro dinámico                                | Solo clientes públicos, `redirect_uri` restringidos, límite por IP, limpieza de clientes sin uso                                                                                                                                                          |
| Phishing en el consentimiento                              | El framework da cliente y host de vuelta; la skill exige mostrarlos                                                                                                                                                                                       |
| Código o token robado                                      | PKCE S256 obligatorio, códigos de 60 s de un solo uso, tokens cortos con `aud` = el MCP, refresh rotativo con detección de reúso                                                                                                                          |
| CSRF y clickjacking en las páginas                         | Lo aplica el framework a las vistas con `@mcpTeamPage` y a las acciones de su controlador                                                                                                                                                                 |
| Confiar en un email no verificado                          | Cada fuente declara `emailVerified`; Microsoft no vincula por email fuera de su tenant                                                                                                                                                                    |
| Passkeys atadas al dominio                                 | La skill exige elegir el dominio definitivo (`MCP_TEAMS_URL`) antes de invitar: cambiarlo invalida las passkeys y obliga a todos los agentes a autorizarse de nuevo                                                                                       |
| Renombrar un servidor deja a todos sin rol en él           | `name` explícito obligatorio en `@mcpServer` con `@mcpTeam`; la skill advierte que es un identificador                                                                                                                                                    |
| Fuerza bruta                                               | Límites en `/token`, `/authorize`, `/register` y las acciones de login                                                                                                                                                                                    |
| Llave de firma comprometida                                | Vive en el entorno, no en la base: un dump de la base no basta para fabricar tokens. Rotarla es cambiar `MCP_TEAMS_SIGNING_KEY` y redesplegar                                                                                                             |

## 14. Capas posteriores

- **Tokens personales** para agentes sin OAuth (solo un header fijo: APIs que llaman a un MCP
  remoto con un token, scripts, automatizaciones). Diseño previsto: un token por miembro y por
  servidor, con el rol actual del miembro (consultado en cada petición), guardado como hash y
  mostrado una sola vez, con vencimiento (90 días como máximo), revocable por el miembro o un
  admin, y con prefijo `wbt_` para los escáneres de secretos. El servidor acepta un JWT o un
  `wbt_…` en el mismo punto donde valida. Queda por decidir dónde se crea: con una herramienta (el
  token pasa por el chat y los logs del proveedor del modelo) o en una página (más segura, una
  página más para el desarrollador).
- **Auto-conexión de Claude (Enterprise Managed Auth):** `/token` acepta el grant
  `urn:ietf:params:oauth:grant-type:jwt-bearer` con el ID-JAG de Claude (o del proveedor de la
  organización), lo valida con los 9 chequeos de la documentación de Anthropic y busca al miembro
  por email verificado. Requiere el Client ID Metadata Document (ya incluido) y, opcionalmente, el
  "express setup" (`ema_issuer:manage` + `ema_setup_endpoint`). Referencia:
  https://claude.com/docs/connectors/building/enterprise-managed-auth
- **Varios equipos por app** (multi-tenancy): no se declararán en código. Serán equipos como
  datos, creados en tiempo de ejecución (uno por empresa cliente, con su dominio y sus admins). Se
  diseña cuando llegue la multi-tenancy del roadmap; una sola organización no lo necesita, porque
  los roles por servidor ya separan quién entra a qué.

## 15. Decisiones

Todas cerradas el 2026-11-28.

1. **¿Un equipo por app o por servidor?** Decidido (2026-11-28):
   - Un equipo por app, implícito: nace de los servidores con `@mcpTeam`. No hay `defineTeam` ni
     objeto de equipo, ni nombre.
   - Cada `@mcpTeam({ login, roles })` define lo de su servidor: cómo se entra (un servidor
     puede aceptar solo Google de la organización y otro solo passkeys) y qué roles hay. Las
     credenciales de los proveedores van en el entorno y las páginas se marcan con
     `@mcpTeamPage`.
   - Roles obligatorios; un rol por persona en cada servidor; sin rol no hay acceso a ese
     servidor. Los roles los da solo un admin: sin rol por defecto y sin roles por grupo. Los
     proveedores validan la identidad; el dominio, el tenant o la org solo limitan quién puede
     iniciar sesión.
     Se descartó un rol por persona para todo el
     equipo (obliga a un rol por cada combinación) y varios roles sumados (obliga a prefijar los
     permisos con el servidor).
   - La multi-tenancy, cuando llegue, serán equipos como datos (§14).

2. **OIDC.** Decidido (2026-11-28): `openid-client` como peer opcional del subpath `mcp-teams`
   (§4). Se descartó el código propio con `JwksKeyStore` + `jsonwebtoken`: la validación del ID
   token tiene detalles fáciles de equivocar, y el principio 6 pide librerías probadas. GitHub,
   que no es OIDC, tiene implementación propia.
3. **Llave de firma.** Decidido (2026-11-28): variable de entorno `MCP_TEAMS_SIGNING_KEY` (llave
   privada P-256 en PEM), como `JWT_SECRET`.
   - Rotarla es cambiar la variable y redesplegar. Los access tokens viejos fallan y los agentes
     los renuevan solos con su refresh token, que no se firma con esta llave (es aleatorio y se
     guarda como hash); nadie vuelve a iniciar sesión.
   - En desarrollo, si falta, el framework genera una y la guarda en `.wabot/`. En producción, si
     falta, la app no arranca y muestra cómo generarla
     (`openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256`).
   - Se descartó generarla y guardarla en la base: quedaría en texto plano, y cualquiera con
     acceso de lectura a la base (un backup, una réplica) podría hacerse pasar por el owner.
4. **Vida de los tokens y caché del miembro.** Decidido (2026-11-28):
   - Access token: 15 min.
   - Refresh token: rotativo, vence tras 30 días sin uso (y en `maxSessionAge` para las fuentes
     externas).
   - Sin caché del miembro: consultar al miembro y su rol en ese servidor es una búsqueda por
     clave, y sin caché "aplica en la siguiente llamada" es literal, incluso con varias
     instancias. Se agrega si algún día se mide que pesa.
5. **¿Cómo se comprueba que quien usa una invitación es la persona invitada?** Decidido
   (2026-11-28):
   - Toda invitación es para un email (y un nombre opcional) que define el admin.
   - Con un proveedor, la cuenta tiene que traer ese email verificado.
   - Con passkey, la página le da un código a la persona, que se lo pasa al admin, y el admin
     confirma el registro con `confirmTeammate` (§8). Se descartó enviar un código por correo:
     haría depender del envío de emails.
   - El email confirmado por un admin no vincula identidades por sí solo; hace falta la misma
     sesión (§8, "Vincular identidades").
6. **Prefijo de endpoints y URL del emisor.** Decidido (2026-11-28): el emisor es el origen
   público de la app sin ruta, tomado de `MCP_TEAMS_URL` (nunca del header `Host`), y los
   endpoints van bajo el prefijo fijo `/_teams`, sin opción para cambiarlo (§6).
7. **Tokens personales.** Decidido (2026-11-28): después de la primera versión (fase 4). La
   primera versión cubre a los agentes con OAuth, y agregarlos no rompe nada (§14).

## 16. Fases

| Fase | Contenido                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Punto de extensión en el núcleo; servidor de autorización (metadata, DCR, Client ID Metadata Document, authorize, token, refresh, revoke, llaves); miembros, roles por servidor, invitaciones, passkeys y su confirmación por el admin; enlace de dueño; herramientas de administración; `McpTeam`, `@mcpTeamPage`, ayudante de navegador; filtrado de `tools/list`; skill `wabot-mcp-teams` y páginas generadas; pruebas |
| 2    | Fuente OIDC con `google()`, `microsoft()`, `oidc()`; restricción por dominio y tenant; `maxSessionAge`                                                                                                                                                                                                                                                                                                                    |
| 3    | `github()`, `slack()`                                                                                                                                                                                                                                                                                                                                                                                                     |
| 4    | Tokens personales; Enterprise Managed Auth                                                                                                                                                                                                                                                                                                                                                                                |

### Fase 1: diferencias con lo diseñado

- `completeJoin(token)` queda para la fase 2: solo hace falta con fuentes que no son passkey. Con
  passkey, la unión va por `joinWithPasskey` / `waitForConfirmation` del ayudante de navegador.
- `MCP_TEAMS_OWNER_EMAIL` no está: necesita un proveedor que compruebe el correo (fase 2).
- `McpTeammate` no trae `identities`.
- Redirecciones: solo `https` o `http` de loopback (cualquier puerto). Un esquema propio como
  `cursor://` se rechaza; se amplía si un cliente real lo necesita.
- Sin ventana de gracia en el refresh: reintentar con un refresh recién rotado revoca la familia.
- Una passkey por miembro: quien la pierde se remueve y se invita de nuevo.
- Los clientes registrados por DCR que nunca se usan no se limpian.
- La sesión del navegador es una cookie firmada (HMAC con llave derivada de la de firma), no una
  tabla.
- `inviteTeammate` recibe varios servidores como lista `"servidor:rol"`: los argumentos de
  herramienta no admiten registros.
- El enlace de dueño se imprime con `console.log`, como las líneas de arranque del runner: el logger
  no muestra nada por defecto.
- `useMemoryRepositories()` (testing) registra también un `InMemoryAuditLog` si no hay uno.
- Agregado en la validación: cuando un admin cambia lo que un miembro puede usar, sus agentes reciben
  `notifications/tools/list_changed` por `subscriptions/listen` (solo los de ese miembro) y vuelven a
  listar sin reconectar. Las confirmaciones siguen siendo formularios vacíos; el mensaje dice qué hace
  cada botón, porque los nombra el cliente ("Enviar" en claude.ai).
- Después de la validación:
  - **Idioma**: `MCP_TEAMS_LANGUAGE` (`en` por defecto, `es`) elige el texto de los formularios de
    confirmación y de los mensajes de error. Cada error de las páginas y de los endpoints de passkey
    tiene su código (`McpTeamErrorCode`); el ayudante de navegador lanza `McpTeamClientError` con
    `code`, para que una página en otro idioma muestre su propio texto. Los resultados y
    descripciones de las herramientas siguen en inglés: son para el modelo. El registro por
    confirmar se nombra por cuánto hace ("hace 2 minutos"), no con una hora ISO.
  - **Usar otra cuenta**: `McpTeam.switchAccount(request)` en la página de consentimiento cierra la
    sesión del navegador, mueve la solicitud a una sesión nueva y va al login de la misma solicitud.
  - **`WABOT_TRUST_PROXY`** (en todo el framework, no solo en equipos): `trust proxy` de Express,
    para que detrás de un proxy o túnel los límites cuenten por cliente y no por el proxy.

## 17. Validación real

Como con el servidor MCP: una app de validación con ngrok, probando cada fase con clientes reales.

- **Claude Code:** registro por DCR, login con passkey, consentimiento, token, refresh silencioso,
  cambio de rol que aplica en la siguiente llamada, baja. Dos servidores con las mismas fuentes y
  roles distintos: el segundo se conecta sin volver a iniciar sesión, y un servidor sin rol queda
  inaccesible.
- **claude.ai:** Client ID Metadata Document (en vez de DCR), consentimiento recordado, herramientas
  de administración con su confirmación. Un invitado con passkey cuyo admin lo confirma desde el
  chat con el código; un segundo registro con el mismo enlace que nunca se confirma.
- **Cursor o VS Code:** al menos un cliente que no sea de Anthropic, para comprobar que el flujo no
  depende de Claude.
- **Fase 2:** Google Workspace con cliente Internal (un invitado entra con su cuenta de Workspace,
  una cuenta personal no; una cuenta suspendida pierde el acceso al pasar `maxSessionAge`) y Microsoft con un tenant de prueba. Un servidor solo
  con Google y otro solo con passkeys: la sesión de uno no abre el otro, y las dos identidades
  quedan en la misma persona.
