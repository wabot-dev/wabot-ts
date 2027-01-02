# Wabot

**Describe tu aplicación. Tu agente la construye.**

Wabot es un framework TypeScript hecho para que lo usen agentes de código, como Claude Code o Codex. Trae resuelto lo difícil de una aplicación con IA (WhatsApp, llamadas, memoria, permisos, base de datos, pruebas) y le enseña a tu agente a usarlo.

[![npm](https://img.shields.io/npm/v/@wabot-dev/framework.svg?style=flat-square)](https://www.npmjs.com/package/@wabot-dev/framework)
[![MIT](https://img.shields.io/badge/licencia-MIT-black.svg?style=flat-square)](LICENSE.md)

```bash
npm create @wabot-dev mi-app
```

Abre la carpeta con tu agente y pídele lo que necesitas.

> **La 3.0 está en beta.** `npm create` instala la versión estable. Para probar la beta en tu proyecto: `npm install @wabot-dev/framework@beta` y después `npx wabot-skills sync`.

## Qué puedes pedirle

| Tú pides                                                   | Wabot ya lo trae resuelto                                                                                                 |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| "Un bot de WhatsApp que agende citas en mi clínica"        | La conexión con WhatsApp, la memoria de cada conversación y las acciones del bot con datos validados                      |
| "Que también conteste el teléfono"                         | Llamadas en tiempo real con la misma personalidad. Se le puede interrumpir, y cuelga al despedirse                        |
| "Que la administradora cambie cómo responde, sin sustos"   | Cada cambio es una versión que debe pasar sus pruebas antes de atender a alguien. Y siempre se puede volver a la anterior |
| "Que cada cliente conecte su número y su cuenta de OpenAI" | Canales y llaves de cada usuario, guardados cifrados, con el consumo en su propia cuenta                                  |
| "Que mi equipo consulte los pedidos desde Claude"          | Un servidor MCP con un rol por persona y entrada con passkey                                                              |
| "Que cada mañana me llegue un resumen por correo"          | Tareas programadas y envío de correo                                                                                      |

Y lo que toda aplicación necesita alrededor: API REST, tiempo real, páginas web, inicio de sesión y datos en Postgres.

## Por qué Wabot

**Tu agente no adivina.** El framework incluye sus propias skills: guías que tu agente lee antes de escribir código. Viajan con cada versión, así que siempre describen la que tienes instalada.

**Un solo cerebro para todos los canales.** Defines una vez quién es el bot y qué puede hacer. Ese mismo bot atiende en WhatsApp, Telegram, Slack, tu web o el teléfono.

**Empieza en un minuto y crece sin reescribir.** Con la llave de un modelo ya puedes conversar con tu bot, sin base de datos ni servidores. Cuando agregas Postgres, el mismo código pasa a producción.

**El trabajo se puede comprobar.** Tu agente prueba conversaciones, llamadas y permisos sin gastar en modelos ni usar llaves. Cuando quieras medir calidad, otro modelo hace de juez.

**Tus usuarios configuran, tú decides hasta dónde.** Pueden conectar canales, crear asistentes o cambiar un comportamiento, siempre dentro de lo que tu aplicación permite.

**El modelo lo eliges tú.** OpenAI, Anthropic, Google, OpenRouter, DeepSeek o xAI. Si uno falla, responde el siguiente de tu lista. Solo instalas lo que usas.

## Qué incluye

- **Conversaciones:** [personalidad y acciones del bot](skills/wabot-mindset/SKILL.md), [canales de chat](skills/wabot-chat/SKILL.md), [voz por teléfono y web](skills/wabot-voice/SKILL.md), [agentes para tu propio código](skills/wabot-agents/SKILL.md)
- **Lo que configuran tus usuarios:** [sus canales](skills/wabot-connected-channels/SKILL.md), [sus llaves de IA](skills/wabot-user-keys/SKILL.md), [sus asistentes](skills/wabot-user-assistants/SKILL.md), [sus agentes de voz con pruebas](skills/wabot-managed-voice-agents/SKILL.md)
- **Conexión con otros agentes:** [servidores MCP](skills/wabot-mcp/SKILL.md), [MCP para equipos](skills/wabot-mcp-teams/SKILL.md)
- **Aplicación:** [páginas web](skills/wabot-ui/SKILL.md), [visitas y campañas](skills/wabot-analytics/SKILL.md), [sistema de diseño](skills/wabot-design/SKILL.md), [API REST](skills/wabot-rest/SKILL.md), [tiempo real](skills/wabot-socket/SKILL.md), [correo](skills/wabot-email/SKILL.md), [tareas en segundo plano](skills/wabot-async/SKILL.md)
- **Base:** [datos y migraciones](skills/wabot-persistence/SKILL.md), [sesiones y llaves de API](skills/wabot-auth/SKILL.md), [validación](skills/wabot-validation/SKILL.md), [configuración](skills/wabot-di-config/SKILL.md), [producción](skills/wabot-ops/SKILL.md), [pruebas](skills/wabot-testing/SKILL.md)

Necesitas Node.js 22. La aplicación compilada también corre en Bun.

## En un proyecto que ya existe

```bash
npm install @wabot-dev/framework
npx wabot-skills sync
```

Repite `sync` cada vez que actualices el framework. Si vienes de la 2.x, pídele a tu agente que lea primero la [guía de la 3.0](skills/wabot-framework/references/upgrade-3.md).

## Si eres un agente

Empieza por [`wabot-framework`](skills/wabot-framework/SKILL.md), que dice cómo arranca un proyecto y qué skill leer para cada parte. En un proyecto instalado están en `node_modules/@wabot-dev/framework/skills/`. Son la única documentación: si algo no está ahí, léelo en los tipos del paquete, no lo supongas.

## Ayuda

[Reporta un problema](https://github.com/wabot-dev/wabot-ts/issues) o escribe a [contact@wabot.dev](mailto:contact@wabot.dev). Licencia [MIT](LICENSE.md).
