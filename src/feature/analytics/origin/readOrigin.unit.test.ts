import assert from 'node:assert/strict'
import test, { describe } from 'node:test'

import { cleanData, cleanText } from '../cleanText'
import { campaignUrl, withCampaignOf } from './campaignUrl'
import { ownReferrer, readOrigin, sameCampaign } from './readOrigin'

const at = 1_800_000_000_000
const origin = (query: string, referrer?: string, ignore?: string[]) => {
  const url = new URL(`https://shop.co/promo${query}`)
  return readOrigin({ url, referrer, landing: '/promo', at, ignore })
}
const base = { landing: '/promo', certainty: 'exact' as const }

describe('readOrigin', () => {
  test('a click of Google Ads, with the template and without it', () => {
    assert.deepEqual(
      origin(
        '?utm_source=google&utm_medium=cpc&utm_campaign=Zapatos&utm_id=77&utm_content=55&utm_term=zapatos%20rojos&gclid=Cj0_AbC',
        'https://www.google.com/',
      ),
      {
        ...base,
        channel: 'paid_search',
        source: 'google',
        campaign: 'Zapatos',
        campaignId: '77',
        adId: '55',
        keyword: 'zapatos rojos',
        click: { kind: 'gclid', id: 'Cj0_AbC', at },
        referrer: 'google.com',
      },
    )
    assert.deepEqual(origin('?gad_source=1&gad_campaignid=77&wbraid=x-Y'), {
      ...base,
      channel: 'paid_search',
      source: 'google',
      campaignId: '77',
      click: { kind: 'wbraid', id: 'x-Y', at },
    })
    // Safari takes the click away, and leaves the rest.
    assert.equal(origin('?utm_source=google&utm_medium=cpc&utm_campaign=Z').channel, 'paid_search')
    assert.equal(origin('?gad_source=1').channel, 'paid_search')
  })

  test('an ad of Meta', () => {
    assert.deepEqual(
      origin(
        '?utm_source=ig&utm_medium=paid&utm_campaign=Madres&utm_id=9&utm_term=8&utm_content=7&fbclid=IwAR',
      ),
      {
        ...base,
        channel: 'paid_social',
        source: 'instagram',
        campaign: 'Madres',
        campaignId: '9',
        adGroupId: '8',
        adId: '7',
        click: { kind: 'fbclid', id: 'IwAR', at },
      },
    )
  })

  test('a fbclid alone does not say that it was an ad', () => {
    const post = origin('?fbclid=IwAR', 'https://l.instagram.com/')
    assert.equal(post.channel, 'social')
    assert.equal(post.source, 'instagram')
    assert.equal(post.maybeAd, true)
    assert.equal(origin('?fbclid=IwAR').source, 'meta')
    assert.equal(origin('?utm_source=facebook&utm_medium=social').maybeAd, undefined)
  })

  test('other links with utm', () => {
    assert.equal(origin('?utm_source=newsletter&utm_medium=email&utm_content=top').channel, 'email')
    assert.equal(origin('?utm_source=newsletter&utm_medium=email&utm_content=top').content, 'top')
    assert.equal(origin('?utm_source=chatgpt.com').channel, 'ai')
    assert.equal(origin('?utm_source=tiktok&utm_medium=cpc').channel, 'paid_social')
    assert.equal(origin('?utm_source=elpais&utm_medium=cpm').channel, 'paid_other')
    assert.equal(origin('?utm_source=volante').channel, 'other')
  })

  test('without campaign, the site it comes from', () => {
    const cases: [string, string, string][] = [
      ['https://www.google.com.co/', 'search', 'google'],
      ['https://www.bing.com/', 'search', 'bing'],
      ['android-app://com.google.android.googlequicksearchbox/', 'search', 'google'],
      ['https://l.facebook.com/', 'social', 'facebook'],
      ['https://t.co/', 'social', 't.co'],
      ['https://claude.ai/', 'ai', 'claude.ai'],
      ['https://gemini.google.com/', 'ai', 'gemini.google.com'],
      ['https://mail.google.com/', 'email', 'mail.google.com'],
      ['https://docs.google.com/', 'referral', 'docs.google.com'],
      ['https://www.elpais.com/nota?id=5', 'referral', 'elpais.com'],
    ]
    for (const [referrer, channel, source] of cases) {
      const found = origin('', referrer)
      assert.deepEqual([found.channel, found.source], [channel, source], referrer)
    }
  })

  test('nothing, this same site or an ignored domain are direct', () => {
    for (const found of [
      origin(''),
      origin('?color=red', 'https://www.shop.co/otra?gclid=1'),
      origin('', 'https://checkout.pagos.co/', ['pagos.co']),
      origin('', 'about:blank'),
      origin('', 'not an address'),
    ]) {
      assert.deepEqual(found, { ...base, channel: 'direct' })
    }
  })

  test('texts are cut, and a click id is whole or it is not', () => {
    const long = origin(`?utm_source=x&utm_campaign=${'a'.repeat(500)}%00b`)
    assert.equal(long.campaign?.length, 200)
    assert.equal(origin(`?gclid=${'a'.repeat(1001)}`).click, undefined)
    assert.equal(origin('?gclid=a%00b').click, undefined)
  })

  test('tells two campaigns apart', () => {
    assert.ok(sameCampaign(origin('?gclid=a'), origin('?gclid=a&utm_source=google')))
    assert.ok(!sameCampaign(origin('?gclid=a'), origin('?gclid=b')))
    assert.ok(!sameCampaign(origin('?utm_source=a'), origin('?utm_source=b')))
  })

  test('the previous page, only if it is of this site', () => {
    const url = new URL('https://www.shop.co/contacto')
    assert.equal(
      ownReferrer({ url, referrer: 'https://shop.co/promo?gclid=1' })?.search,
      '?gclid=1',
    )
    assert.equal(ownReferrer({ url, referrer: 'https://otro.co/promo?gclid=1' }), undefined)
  })
})

describe('links', () => {
  test('campaignUrl adds the parameters to an address or a path', () => {
    assert.equal(
      campaignUrl('/promo?color=rojo#talla', { source: 'whatsapp', campaign: 'día de la madre' }),
      '/promo?color=rojo&utm_source=whatsapp&utm_campaign=d%C3%ADa+de+la+madre#talla',
    )
  })

  test('withCampaignOf adds only what the address does not say', () => {
    const left = new URLSearchParams('?gclid=A&utm_source=google&token=secret')
    assert.equal(withCampaignOf('/es', left), '/es?gclid=A&utm_source=google')
    assert.equal(
      withCampaignOf('/es?a=%20b&gclid=Z#x', left),
      '/es?a=%20b&gclid=Z&utm_source=google#x',
    )
    assert.equal(withCampaignOf('/es?a=%20b', new URLSearchParams('token=1')), '/es?a=%20b')
  })
})

test('cleans what Postgres refuses inside JSON', () => {
  assert.equal(cleanText('a\u0000b\ud800', 10), 'a b')
  assert.equal(cleanText('hola 👋', 6), 'hola')
  assert.equal(cleanText('\n', 10), undefined)
  assert.deepEqual(cleanData({ a: 'x\u0000', b: [1, '👋'], c: undefined }), {
    a: 'x',
    b: [1, '👋'],
  })
  const loop: Record<string, unknown> = {}
  loop.self = loop
  assert.equal(cleanData(loop), undefined)
})
