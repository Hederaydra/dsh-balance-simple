import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

const root = new URL('../', import.meta.url)
const readJson = async path => JSON.parse(await readFile(new URL(path, root), 'utf8'))

test('package manifest declares a DSH bundle and client entry', async () => {
  const pkg = await readJson('package.json')
  assert.equal(pkg.name, 'dsh-balance-simple')
  assert.equal(pkg.version, '1.1.0')
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.engines.dsh, '^0.4.0-rc.2')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.equal(pkg.dsh.client.immediately, true)
  assert.equal(pkg.exports['./client'], './client.js')
  assert.equal(pkg.exports['./icon'], './icon.svg')
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json')
  assert.ok(pkg.files.includes('client.js'))
  assert.ok(pkg.files.includes('usage.js'))
  assert.ok(pkg.files.includes('update.js'))
  assert.ok(pkg.files.includes('icon.svg'))
  assert.ok(pkg.files.includes('locale/*.json'))
  assert.ok(pkg.files.includes('README.md'))
  assert.ok(!pkg.files.includes('docs'))
})

test('bundle patch points at the package name', async () => {
  const patch = await readFile(new URL('cordis.patch.yml', root), 'utf8')
  assert.match(patch, /id:\s*dsh-balance-simple/)
  assert.match(patch, /name:\s*['"]?dsh-balance-simple['"]?/)
})

test('display metadata is present in Chinese and English', async () => {
  const zh = await readJson('locale/zh.json')
  const en = await readJson('locale/en.json')
  assert.equal(zh.meta.title, '余额插件简约版')
  assert.match(zh.meta.description, /开演之刻已至/)
  assert.match(zh.meta.description, /此处应有/)
  assert.match(zh.meta.description, /今日用额/)
  assert.match(zh.meta.description, /检查更新/)
  assert.match(zh.meta.description, /距开演之刻/)
  assert.match(zh.meta.description, /掌声/)
  assert.match(zh.meta.description, /会话顶部右侧/)
  assert.equal('detail' in zh.meta, false)
  assert.equal(en.meta.title, 'Balance plugin lite')
  assert.match(en.meta.description, /Session header/)
  assert.match(en.meta.description, /update checks/)
  assert.equal('detail' in en.meta, false)
})

test('icon is self-contained SVG within the plugin-manager size limit', async () => {
  const svg = await readFile(new URL('icon.svg', root), 'utf8')
  assert.ok(Buffer.byteLength(svg) <= 256 * 1024)
  assert.match(svg, /^<svg[^>]*viewBox="0 0 36 36"/)
  assert.doesNotMatch(svg, /<script|<style|<image|<foreignObject|\b(?:href|src)\s*=\s*["']https?:/i)
})
