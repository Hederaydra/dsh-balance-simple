import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  REPOSITORY_URL,
  UPDATE_MANIFEST_URL,
  collectUpdateCheck,
  compareSemver,
  parseRemoteManifest,
  parseVersion,
} from '../update.js'

const encodeManifest = manifest =>
  Buffer.from(JSON.stringify(manifest), 'utf8').toString('base64')

const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

test('parseVersion accepts strict versions with optional v prefix, prerelease, and build', () => {
  assert.deepEqual(parseVersion('1.2.3'), {
    major: 1, minor: 2, patch: 3, prerelease: [],
  })
  assert.deepEqual(parseVersion('v0.4.0-rc.2+build.7'), {
    major: 0, minor: 4, patch: 0, prerelease: ['rc', '2'],
  })
  for (const bad of [null, undefined, 123, '', '1.2', 'v', '01.2.3', '1.02.3', '1.2.03', ' 1.2.3 x', '1.2.3-']) {
    assert.equal(parseVersion(bad), null, String(bad))
  }
})

test('compareSemver orders releases and prereleases', () => {
  assert.equal(compareSemver('1.2.3', '1.2.3'), 0)
  assert.equal(compareSemver('1.2.3', 'v1.2.3+build.9'), 0)
  assert.equal(compareSemver('1.2.3', '1.2.4'), -1)
  assert.equal(compareSemver('1.3.0', '1.2.9'), 1)
  assert.equal(compareSemver('2.0.0', '1.99.99'), 1)
  assert.equal(compareSemver('1.2.3-alpha', '1.2.3'), -1)
  assert.equal(compareSemver('1.2.3', '1.2.3-rc.1'), 1)
  assert.equal(compareSemver('1.2.3-alpha', '1.2.3-alpha.1'), -1)
  assert.equal(compareSemver('1.2.3-alpha.2', '1.2.3-alpha.10'), -1)
  assert.equal(compareSemver('1.2.3-beta', '1.2.3-alpha'), 1)
  assert.throws(
    () => compareSemver('1.2', '1.2.3'),
    error => error.code === 'protocol',
  )
})

test('parseRemoteManifest decodes GitHub contents API payloads', () => {
  const manifest = { name: 'dsh-balance-simple', version: '1.2.0' }
  const content = encodeManifest(manifest).replace(/(.{20})/g, '$1\n')
  assert.deepEqual(
    parseRemoteManifest({ type: 'file', encoding: 'base64', content }),
    manifest,
  )
  assert.deepEqual(parseRemoteManifest(manifest), manifest)
})

test('parseRemoteManifest rejects malformed or unexpected payloads', () => {
  const wrongVersion = encodeManifest({ version: 120 })
  for (const payload of [
    null,
    {},
    { encoding: 'base64', content: 'not-json' },
    { encoding: 'utf8', content: encodeManifest({ version: '1.2.0' }) },
    { encoding: 'base64', content: wrongVersion },
  ]) {
    assert.throws(
      () => parseRemoteManifest(payload),
      error => error.code === 'protocol',
    )
  }
})

test('collectUpdateCheck reports newer, equal, and older remote versions', async () => {
  const cases = [
    ['1.2.0', '1.1.0', true],
    ['1.1.0', '1.1.0', false],
    ['1.0.9', '1.1.0', false],
    ['v1.1.0-rc.1', '1.1.0', false],
    ['1.1.0', '1.1.0-rc.1', true],
  ]
  for (const [latestVersion, currentVersion, updateAvailable] of cases) {
    const result = await collectUpdateCheck({
      currentVersion,
      fetchImpl: async () => jsonResponse({
        type: 'file',
        encoding: 'base64',
        content: encodeManifest({ name: 'dsh-balance-simple', version: latestVersion }),
      }),
      now: new Date('2027-01-01T00:00:00.000Z'),
    })
    assert.deepEqual(result, {
      ok: true,
      currentVersion,
      latestVersion,
      updateAvailable,
      releaseUrl: REPOSITORY_URL,
      checkedAt: '2027-01-01T00:00:00.000Z',
    })
  }
})

test('collectUpdateCheck requests the main-branch manifest without credentials', async () => {
  let seen
  const result = await collectUpdateCheck({
    currentVersion: '1.1.0',
    fetchImpl: async (url, init) => {
      seen = { url, init }
      return jsonResponse({ version: '1.2.0' })
    },
    now: new Date('2027-01-01T00:00:00.000Z'),
  })
  assert.equal(seen.url, UPDATE_MANIFEST_URL)
  assert.equal(seen.init.method, 'GET')
  assert.equal(seen.init.headers.accept, 'application/vnd.github+json')
  assert.equal(seen.init.headers['x-github-api-version'], '2022-11-28')
  assert.equal(seen.init.headers['user-agent'], 'dsh-balance-simple-updater')
  assert.equal('authorization' in seen.init.headers, false)
  assert.ok(seen.init.signal instanceof AbortSignal)
  assert.equal(result.latestVersion, '1.2.0')
  assert.equal(result.releaseUrl, REPOSITORY_URL)
})

test('collectUpdateCheck classifies upstream, network, timeout, and protocol failures', async () => {
  await assert.rejects(
    collectUpdateCheck({
      currentVersion: '1.1.0',
      fetchImpl: async () => new Response('rate limited', { status: 403 }),
    }),
    error => error.code === 'upstream',
  )
  await assert.rejects(
    collectUpdateCheck({
      currentVersion: '1.1.0',
      fetchImpl: async () => { throw new TypeError('offline') },
    }),
    error => error.code === 'network',
  )
  await assert.rejects(
    collectUpdateCheck({
      currentVersion: '1.1.0',
      fetchImpl: async () => {
        const error = new Error('timed out')
        error.name = 'TimeoutError'
        throw error
      },
    }),
    error => error.code === 'timeout',
  )
  await assert.rejects(
    collectUpdateCheck({
      currentVersion: '1.1.0',
      fetchImpl: async () => new Response('not json', { status: 200 }),
    }),
    error => error.code === 'protocol',
  )
  await assert.rejects(
    collectUpdateCheck({
      currentVersion: '1.1.0',
      fetchImpl: async () => jsonResponse({ encoding: 'base64', content: encodeManifest({ version: 'bad' }) }),
    }),
    error => error.code === 'protocol',
  )
  await assert.rejects(
    collectUpdateCheck({
      currentVersion: 'bad',
      fetchImpl: async () => { throw new Error('must not fetch') },
    }),
    error => error.code === 'internal',
  )
})
