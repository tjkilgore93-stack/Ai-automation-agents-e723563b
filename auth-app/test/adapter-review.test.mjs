import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
test('preview adapter targets a dedicated Worker and routes app requests through it', () => {
 const config = read('../cloudflare.config.ts')
 assert.match(config, /name: "hyperfya-auth-preview"/)
 assert.match(config, /entrypoint: "vinext\/server\/fetch-handler"/)
 assert.match(config, /runWorkerFirst: \["\/\*"/)
})
test('review build has no deploy script and preserves founder tests and lockfile dependency contract', () => {
 const pkg = JSON.parse(read('../package.json'))
 const lock = JSON.parse(read('../package-lock.json'))
 assert.equal(pkg.scripts['build:vinext'], 'vite build')
 assert.equal(pkg.scripts['deploy:vinext'], undefined)
 assert.match(pkg.scripts['test:me'], /founder-entitlement\.test\.mjs/)
 assert.deepEqual(pkg.dependencies, lock.packages[''].dependencies)
 assert.deepEqual(pkg.devDependencies, lock.packages[''].devDependencies)
 assert.equal(lock.packages['node_modules/fflate'].version, '0.8.4')
})
