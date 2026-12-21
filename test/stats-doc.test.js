/**
 * 汇总文档读写（stats/<openid>）
 * 运行：node test/stats-doc.test.js
 */
const assert = require('assert')
const metrics = require('../cloudfunctions/room/metrics.js')

let data = null
let countCalls = 0

function applyInc(target, patch) {
  Object.keys(patch).forEach(function (k) {
    const v = patch[k]
    if (v && typeof v === 'object' && v.$inc !== undefined) {
      target[k] = (target[k] || 0) + v.$inc
    } else {
      target[k] = v
    }
  })
}

const db = {
  collection: function () {
    return {
      doc: function () {
        return {
          get: function () {
            if (!data) return Promise.reject(new Error('document not exists'))
            return Promise.resolve({ data: JSON.parse(JSON.stringify(data)) })
          },
          update: function (o) {
            if (!data) return Promise.reject(new Error('document not exists'))
            applyInc(data, o.data)
            return Promise.resolve({ stats: { updated: 1 } })
          },
          set: function (o) {
            data = Object.assign({}, o.data)
            return Promise.resolve({ stats: { updated: 1 } })
          }
        }
      },
      where: function (where) {
        return {
          count: function () {
            countCalls++
            const status = where && where.status
            return Promise.resolve({ total: status === 'playing' ? 3 : status === 'ended' ? 4 : 7 })
          }
        }
      }
    }
  }
}

const _ = { inc: function (n) { return { $inc: n } } }
const buildWhere = function (cmd, openid, opts) { return { status: opts && opts.status } }

let passed = 0
function ok(name, fn) {
  return Promise.resolve(fn()).then(function () {
    passed++
    console.log('  OK  ' + name)
  })
}

async function run() {
  console.log('\n【汇总文档】')

  await ok('文档不存在时 bump 静默跳过，不影响记分', async function () {
    await metrics.bump(db, _, 'o1', { all: 1, playing: 1 })
    assert.strictEqual(await metrics.read(db, 'o1'), null)
  })

  await ok('recount 用真实 count 建文档', async function () {
    const c = await metrics.recount(db, _, 'o1', buildWhere, false)
    assert.deepStrictEqual({ all: c.all, playing: c.playing, ended: c.ended }, { all: 7, playing: 3, ended: 4 })
    const hit = await metrics.read(db, 'o1')
    assert.strictEqual(hit.all, 7)
  })

  await ok('建房加一、结束换一、删房减一', async function () {
    await metrics.bump(db, _, 'o1', { all: 1, playing: 1 })
    assert.strictEqual(data.all, 8)
    assert.strictEqual(data.playing, 4)

    await metrics.bump(db, _, 'o1', { playing: -1, ended: 1 })
    assert.strictEqual(data.playing, 3)
    assert.strictEqual(data.ended, 5)

    await metrics.bump(db, _, 'o1', { all: -1, ended: -1 })
    assert.strictEqual(data.all, 7)
    assert.strictEqual(data.ended, 4)
  })

  await ok('空 openid 直接返回，不产生写请求', async function () {
    const before = data.all
    await metrics.bump(db, _, '', { all: 1 })
    assert.strictEqual(data.all, before)
  })

  await ok('汇总文档读失败时返回 null，调用方可以重建', async function () {
    data = null
    assert.strictEqual(await metrics.read(db, 'o1'), null)
  })

  console.log('\n通过 ' + passed + ' 项')
}

run().catch(function (e) {
  console.error(e)
  process.exitCode = 1
})
