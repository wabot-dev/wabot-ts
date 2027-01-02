---
name: wabot-analytics
description: Use when a Wabot app needs to know its visits, where they come from, what is clicked, or which ad campaign brought a lead or a sale — without Google Analytics or Clarity. Covers @analytics (visitorData, events, middlewares, remember, autoStart, keepDays, timeZone, ignoreReferrers, linkBeforeLogin), the Analytics service (record with ref, visits, origins, campaigns, clicks, actions, conversions, conversionsCsv, originOf, journey, exportUser, deleteUser, deleteRef), exact vs probable origins, gclid / fbclid / utm_* and how to set up the links of Google Ads and Meta Ads, redirect(…, { keepCampaign }), data-track, <PageData>, analytics false in @uiController / @view, startVisits / stopVisits / rememberVisitor / visitHeaders, campaignUrl, what is stored and for how long, and testing it with ui.visit().
---

# Analytics — visits, and the campaign of each lead

Off until a class of the app has `@analytics`. Then the framework records the visits of the pages (`@uiController`), their clicks and their `@action` calls in the app's own database, and ties each lead to the campaign that brought it. Nothing leaves the app.

**Turning measuring on does not authorize changing the interface. Don't add notices, texts or screens for it. Tell the developer what will be recorded (see "What is stored") and let them decide.** The framework has no dashboard either: it answers questions, and the app shows them if it was asked to.

## Turn it on

```typescript
import { analytics } from '@wabot-dev/framework'

@analytics()
export class ShopAnalytics {}
```

One class per app, anywhere in `src/`. With the app's own data and events:

```typescript
import {
  analytics,
  Auth,
  IAnalytics,
  isIn,
  isNumber,
  isOptional,
  isString,
  maxLength,
} from '@wabot-dev/framework'

export class VisitorData {
  @isOptional() @isString() @maxLength(64) userId?: string
  @isOptional() @isIn(['free', 'pro']) plan?: string
}
export class LeadEvent {
  @isString() form!: string
}
export class SaleEvent {
  @isNumber() value!: number
}
export type ShopEvents = { lead: LeadEvent; sale: SaleEvent }

@analytics({
  visitorData: VisitorData,
  events: { lead: LeadEvent, sale: SaleEvent },
  middlewares: [ReadSession], // the ones of a view that read the session
  timeZone: 'America/Bogota', // where a day starts; default UTC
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

- `visitorData()` runs on the server, so a visitor cannot pretend to be another one. Only the declared fields are stored. `userId` is special: that person is recognized in any device.
- If a middleware rejects (nobody signed in), the event is stored without that data. The middlewares may renew a session cookie but never answer.
- Inside an `@action` or a REST handler, `visitorData()` sees what **that route's own** middlewares left. On a route without them nobody is signed in: pass `{ userId }` to `record`.

| Option            | Default  | What it does                                                                                       |
| ----------------- | -------- | -------------------------------------------------------------------------------------------------- |
| `remember`        | `'none'` | What the browser keeps, below                                                                      |
| `autoStart`       | `true`   | `false`: nothing is measured in a page until it calls `startVisits()`                              |
| `keepDays`        | `90`     | How long each visit, click and action is kept; then only the totals of the day                     |
| `ignoreReferrers` | `[]`     | Domains that are never an origin: a payment gateway that takes over 30 minutes, another own domain |
| `linkBeforeLogin` | `false`  | `journey`, `exportUser` and `deleteUser` include what was done in the same visit before signing in |

## Record a lead, and its sale

```typescript
constructor(private analytics: Analytics<ShopEvents>) {}

@action()
async contact(input: ContactDto) {
  const lead = await this.leads.add(input)
  await this.analytics.record('lead', { form: 'contact' }, { ref: lead.id })
}

// Days later, from anywhere: a webhook, a cron, a tool of the bot.
await this.analytics.record('sale', { value: 120000 }, { ref: lead.id })
```

- `ref` is the app's own id. What is recorded later with the same `ref` has the campaign of the first one: the app neither stores nor passes the origin.
- It works as deep as needed: a singleton service called by the action knows whose visit it is.
- `record` never throws nor waits for the database. An event that is not declared, or not valid, stays in the log.
- Values that come from the browser (the campaign, the visit) can be made up. They are good for statistics, not for permissions nor for paying commissions.

A request that the page makes by itself (a `fetch` to a REST route) says its visit with `visitHeaders()`; `callAction` and a plain `<form method="post">` already do:

```typescript
import { visitHeaders } from '@wabot-dev/framework/ui'
await fetch('/api/leads', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...visitHeaders() },
  body,
})
```

## How sure the origin is

Each origin has `certainty`: `'exact'` if the browser said it, `'probable'` if it was worked out by looks — the address and the browser, hashed with a secret that changes every day. Two phones of the same company can look the same, so never show a `probable` one as a fact.

| `remember`     | What the browser keeps                                  | The origin of a lead                                                                                                  |
| -------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `'none'`       | Nothing                                                 | Exact if the form is in the landing page, in the next one, or in `app: true` pages. If not, `probable`, that same day |
| `'visit'`      | A random id in `sessionStorage`, until the tab closes   | Exact during the visit                                                                                                |
| `{ days: 90 }` | A cookie `wabot_visitor` (random id, `HttpOnly`, `Lax`) | Exact days later too, in that browser                                                                                 |

A page can change it for its visitor, from an island: `rememberVisitor({ days: 90 })`, `rememberVisitor('none')`. The browser keeps the choice. `startVisits()` and `stopVisits()` last until the browser loads another page. A page without islands imports them from the script itself: `import('/_wabot/visit.js')`. Which level, and when, is the developer's decision.

A visit starts with a page, and ends after 30 minutes without anything or when another campaign arrives. Another site in the middle of it (a payment gateway) does not change its origin, and a later direct visit keeps the last known one.

## The links of the ads

The click id (`gclid`, `gbraid`, `wbraid`, `fbclid`) says the platform; the campaign has to be in the link:

| Where      | Parameters                                                                                                                                                              |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Google Ads | `utm_source=google&utm_medium=cpc&utm_campaign=NAME&utm_id={campaignid}&utm_content={creative}&utm_term={keyword}` in the tracking template, with auto-tagging on       |
| Meta Ads   | `utm_source={{site_source_name}}&utm_medium=paid&utm_campaign={{campaign.name}}&utm_id={{campaign.id}}&utm_term={{adset.id}}&utm_content={{ad.id}}` in "URL parameters" |

- Google only replaces ids, not names: `NAME` is written by hand in each campaign.
- A visit with only `fbclid` is `channel: 'social'` with `maybeAd: true`: Facebook adds it to ordinary posts too. With `utm_medium=paid` it is an ad.
- The ad should point straight to its page. A `redirect()` loses the parameters of the address; the server notes the campaign down and the visit gets it as `probable`. `redirect('/es', { keepCampaign: true })` carries them in the address and it is `exact` — not for a signed address, nor for a page that redirects to remove them.
- For what the app shares where nothing says the origin (WhatsApp, an email): `campaignUrl('https://shop.co/promo', { source: 'newsletter', medium: 'email', campaign: 'may' })`.

Ads that open a WhatsApp chat have no page: their leads are not traced yet.

## Name the clicks that matter — `data-track`

Clicks on links and buttons are recorded by themselves. Give the ones the business asks about a name of their own:

```tsx
<button data-track="book-appointment">Book an appointment</button>
<div data-track="plan-pro">…</div>
```

- **Don't create an `id` to measure something.** An `id` belongs to styles and labels, and whoever renames it breaks the count without knowing.
- Keep the name when the text changes or is translated. Without `data-track` the name is the destination of the link, or else the `id`, or else the text: a new text starts a new count.
- In a page with middlewares the text is never stored: a button there with neither `data-track` nor `id` is not recorded.
- Anything that is not a link nor a button (a card, an image) counts only with `data-track`. On a container, it names every click inside it that has no name of its own.
- The name is stored as written: nothing about a person in it (`call-client`, not `call-ana`).
- It is an attribute that nobody sees. It measures clicks, not whether something was seen.

## In the pages

All optional:

- `<PageData category={product.category} />` (from `@wabot-dev/framework/ui`) stores it with the visits to that page, to ask `visits({ page: { category: 'shoes' } })`. It goes through the browser: nothing private.
- `analytics: false` in `@uiController` or `@view` leaves pages out (and, in the controller, its actions). Pages with `SensitivePageGuard` are already out; `analytics: true` brings one in.

## Ask

```typescript
const { visits, dailyVisitors, rows } = await this.analytics.visits({
  from: '2027-01-01',
  to: '2027-01-31',
  by: 'page',
})
const campaigns = await this.analytics.campaigns() // the last 30 days
// [{ channel: 'paid_search', source: 'google', campaign: 'May', campaignId: '77',
//    visits: { total: 320, probable: 41 }, dailyVisitors: 290, conversions: { lead: { total: 12, probable: 2 } } }]
```

| Method                                               | Answers                                                                                     |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `visits({ by, page })`                               | By `'day'` (default), `'page'`, `'country'` or `'device'`                                   |
| `origins()`, `campaigns()`                           | Where they come from, and how many leads and sales each one left                            |
| `clicks()`, `actions()`                              | What is used the most                                                                       |
| `conversions({ name, limit, before })`               | What was recorded, newest first: `at`, `name`, `ref`, `values`, `userId`, `origin`, `first` |
| `conversionsCsv()`                                   | The same as a file, with the click id and its time                                          |
| `originOf(ref)`                                      | The campaign of one lead                                                                    |
| `journey(userId)`                                    | What a user did, in order                                                                   |
| `exportUser(id)`, `deleteUser(id)`, `deleteRef(ref)` | All that is stored about a user; delete it; delete one lead                                 |

- All the ones of a period take `from`, `to` (`YYYY-MM-DD`, included) and `where: { plan: 'pro' }`. `where` and `page` only reach the last `keepDays`.
- `dailyVisitors` adds up the visitors of each day: whoever comes on three days counts three times. Label it so.
- The service checks no permissions: whoever shows an answer guards it (`wabot-auth`). Campaign names and clicks are written by visitors: show them as text, never as HTML.
- The cost of the ads is not here: Google and Meta have it.

## What is stored

In the schema `wabot`, or in memory without `DATABASE_URL` (the last 10,000 events, until the process ends):

- **For `keepDays`**: each visit (landing path, site or campaign it came from, click id, country by the time zone of the browser, `mobile` / `tablet` / `desktop`), each page, click and `@action` name, with the declared `visitorData`. Then only the totals of each day.
- **Until the app deletes it**: what `record` stored.
- **Never**: the IP address, what is typed in a form, the arguments of an action, other parameters of the address, and — in pages with middlewares — the text of a button or the real path: the route is stored (`/orders/:id`).

Robots that say so are not counted. An iPad counts as a desktop.

Behind a proxy `WABOT_TRUST_PROXY` has to be set (`wabot-ops`), or all the visitors look like one; the log says it.

## Test it

```typescript
import { createUiHarness, useMemoryRepositories } from '@wabot-dev/framework/testing'

useMemoryRepositories()
const ui = await createUiHarness({ controllers: [SiteController], analytics: ShopAnalytics })

const visit = await ui.visit('/promo?gclid=abc&utm_campaign=May', {
  referrer: 'https://www.google.com/',
})
await ui.action('/_action/contact', { name: 'Ana' }, { headers: visit.headers })

const [lead] = await container.resolve(Analytics).conversions({ name: 'lead' })
assert.equal(lead.origin?.campaign, 'May')
await ui.close()
```

`ui.visit(path, { referrer, headers })` opens the page as a browser does; `visit.headers` is what that browser sends next. `ui.get()` measures nothing.
