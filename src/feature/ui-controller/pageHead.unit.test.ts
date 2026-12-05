import assert from 'node:assert/strict'
import test, { after, before } from 'node:test'
import { h } from 'preact'

import { Head } from '@/addon/ui/preact/Head'
import { isString } from '@/core/validation'
import { uiController, view } from '@/feature/ui-controller'
import { createUiHarness, UiHarness } from '@/testing'

class FormPage {
  @isString() slug!: string
}

const FORMS: Record<string, { title: string; intro: string; image: string }> = {
  demo: { title: 'Pide tu demo', intro: 'Te llamamos en un día', image: 'https://x.test/demo.png' },
}

function Layout() {
  return h(
    'div',
    null,
    h(Head, { title: 'Acme', meta: [{ name: 'description', content: 'Acme' }] }),
  )
}

@uiController({ path: '/f', lang: 'es', app: true })
class FormsController {
  @view({ path: ':slug', title: 'Formulario', meta: { robots: 'noindex' } })
  form(input: FormPage) {
    const form = FORMS[input.slug]!
    return h(
      'main',
      null,
      h(Layout, null),
      h(Head, {
        title: form.title,
        meta: [
          { name: 'description', content: form.intro },
          { property: 'og:title', content: form.title },
          { property: 'og:image', content: form.image },
        ],
      }),
      h('h1', null, form.title),
    )
  }

  @view({ path: 'plain/page', title: 'Plain', lang: 'pt' })
  plain() {
    return h('main', null, 'plain')
  }
}

@uiController({ path: '/en', app: true })
class EnglishController {
  @view()
  index() {
    return h('main', null, h(Head, { lang: 'fr', title: '<Bonjour> & "salut"' }))
  }
}

let harness: UiHarness

before(async () => {
  harness = await createUiHarness({ controllers: [FormsController, EnglishController] })
})

after(async () => {
  await harness.close()
})

test('<Head> sets the title, lang and meta of each request, over the decorators', async () => {
  const page = await harness.get('/f/demo')
  const head = page.text.split('<body>')[0]!
  assert.match(page.text, /^<!doctype html><html lang="es">/, 'the controller lang')
  assert.match(
    head,
    /<title>Pide tu demo<\/title>/,
    'the last <Head> wins: the view over its layout',
  )
  assert.equal(head.match(/<title>/g)?.length, 1)
  assert.match(head, /<meta name="robots" content="noindex">/, '@view meta stays')
  assert.match(head, /<meta name="description" content="Te llamamos en un día">/)
  assert.equal(head.match(/name="description"/g)?.length, 1, 'one per name')
  assert.match(head, /<meta property="og:title" content="Pide tu demo">/)
  assert.match(head, /<meta property="og:image" content="https:\/\/x\.test\/demo\.png">/)
  assert.doesNotMatch(page.text.split('<body>')[1]!, /og:title/, 'nothing in the body')
})

test('without <Head>: the view title and lang, then the controller, then en', async () => {
  const plain = await harness.get('/f/plain/page')
  assert.match(plain.text, /<html lang="pt">/)
  assert.match(plain.text, /<title>Plain<\/title>/)

  const english = await harness.get('/en')
  assert.match(english.text, /<html lang="fr">/)
  assert.match(english.text, /<title>&lt;Bonjour&gt; &amp; &quot;salut&quot;<\/title>/, 'escaped')
})

test('a boosted navigation gets the title, lang and named meta of the page', async () => {
  const nav = await harness.get('/f/demo', { headers: { 'X-Wabot-Nav': '1' } })
  assert.equal(nav.status, 200)
  const fragment = nav.json()
  assert.equal(fragment.title, 'Pide tu demo')
  assert.equal(fragment.lang, 'es')
  assert.deepEqual(fragment.meta, { robots: 'noindex', description: 'Te llamamos en un día' })
})

test('outside a render, <Head> does nothing', () => {
  assert.equal(Head({ title: 'x' }), null)
})
