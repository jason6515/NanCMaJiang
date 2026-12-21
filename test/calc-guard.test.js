/**
 * 算分单输入互斥：胡家与点炮不能是同一人。
 * 运行：node test/calc-guard.test.js
 */
const assert = require('assert')
const mixin = require('../miniprogram/utils/calcMixin.js')

let toasts = []
global.wx = {
  showToast: function (opt) { toasts.push(opt.title) },
  showModal: function () {},
  showLoading: function () {},
  hideLoading: function () {}
}

function setPath(obj, key, value) {
  const parts = key.split('.')
  let cur = obj
  for (let i = 0; i < parts.length - 1; i++) cur = cur[parts[i]]
  cur[parts[parts.length - 1]] = value
}

function makePage() {
  const page = mixin.createPage({
    guardEnded: function () { return false },
    calcSeats: function () { return [{ nick: '甲' }, { nick: '乙' }, { nick: '丙' }, { nick: '丁' }] },
    calcTotals: function () { return [0, 0, 0, 0] }
  })
  page.mySeat = 0
  page.setData = function (patch) {
    const self = this
    Object.keys(patch).forEach(function (k) { setPath(self.data, k, patch[k]) })
  }
  page.data.form.winType = 'ron'
  return page
}

function tap(obj, index) {
  return { currentTarget: { dataset: { index: index } } }
}

let passed = 0
const failures = []
function t(name, fn) {
  try {
    fn()
    passed++
    console.log('  OK  ' + name)
  } catch (e) {
    failures.push(name + ' :: ' + e.message)
    console.log('  FAIL  ' + name + '\n        ' + e.message)
  }
}

t('换胡家时，冲突的点炮被清掉', function () {
  const page = makePage()
  page.data.form.winner = 0
  page.data.form.discarder = 1
  page.onWinner(tap(page, 1))
  assert.strictEqual(page.data.form.winner, 1)
  assert.strictEqual(page.data.form.discarder, -1, '点炮不该还停在新的胡家身上')
  assert.strictEqual(page.data.preview.ok, false, '缺牌型信息时应提示')
})

t('点炮不能选成胡家本人', function () {
  toasts = []
  const page = makePage()
  page.data.form.winner = 2
  page.data.form.discarder = -1
  page.onDiscarder(tap(page, 2))
  assert.strictEqual(page.data.form.discarder, -1, '选择应被拒绝')
  assert.strictEqual(toasts.length, 1)
  assert.ok(/不能是胡牌人/.test(toasts[0]))
})

t('合法点炮可以正常选中并算出四家分数', function () {
  const page = makePage()
  page.data.form.winner = 0
  page.data.form.pattern = 'ping'
  page.onDiscarder(tap(page, 3))
  assert.strictEqual(page.data.form.discarder, 3)
  assert.strictEqual(page.data.preview.ok, true)
  const sum = page.data.players.reduce(function (a, p) {
    return a + Number(String(p.deltaText).replace('+', ''))
  }, 0)
  assert.strictEqual(sum, 0, '四家合计恒为 0')
})

console.log('\n———————————————')
if (failures.length) {
  console.log('失败 ' + failures.length + ' 项：')
  failures.forEach(function (f) { console.log('  · ' + f) })
  process.exitCode = 1
} else {
  console.log('通过 ' + passed + ' / ' + passed)
}
