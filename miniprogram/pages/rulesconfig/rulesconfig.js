const api = require('../../utils/api.js')
const scoring = require('../../utils/scoring.js')
const ops = require('../../utils/roomOps.js')
const ui = require('../../utils/ui.js')

/* 数值项只写文案，上下限统一取 scoring.RULE_LIMITS，避免两处各改一遍 */
const NUMBER_DEFS = [
  { key: 'kongBloomMul', label: '杠开倍率', note: '在自摸 ×2 之上再乘' },
  { key: 'jingDiaoMul', label: '精钓倍率', note: '单吊摸精' },
  { key: 'deGuoMul', label: '德国倍率', note: '' },
  { key: 'deZhongDeMul', label: '德中德倍率', note: '' },
  { key: 'deBonus', label: '精钓/德国附加', note: '精钓、德国、德中德额外加的子' }
]

const SWITCH_DEFS = [
  { key: 'dealerDouble', label: '庄家那份翻倍', note: '只影响胡牌；庄付双倍，庄胡则三家双倍' }
]

Page({
  data: {
    code: '',
    isDefault: false,
    rules: null,
    numbers: [],
    switches: [],
    canEdit: false,
    ended: false,
    saving: false,
    preview: '',
    /* 拉不到房间房规时给错误态 + 重试：否则整页只剩空标题，像白屏 */
    loadFail: false,
    loadErr: ''
  },

  onLoad: function (options) {
    const code = (options && options.code) || ''
    this.setData({ code: code, isDefault: !code })
    wx.setNavigationBarTitle({ title: code ? '房规' : '默认房规' })

    if (!code) {
      this.fill(api.defaultRules(), true)
      return
    }

    const that = this
    this.setData({ loadFail: false, loadErr: '' })
    api
      .getRoom(code)
      .then(function (room) {
        const ended = room.status === ops.STATUS.ENDED
        that.setData({ ended: ended })
        that.fill(room.ruleConfig, !!room._you && room._you.isOwner && !ended)
      })
      .catch(function (err) {
        that.setData({
          loadFail: true,
          loadErr: (err && err.message) || '网络不稳，稍后再试'
        })
      })
  },

  /** 错误态「重试」：重新拉一次房规 */
  onRetry: function () {
    if (this.data.isDefault) return
    this.onLoad({ code: this.data.code })
  },

  onBack: function () {
    if (getCurrentPages().length > 1) wx.navigateBack()
    else wx.switchTab({ url: '/pages/mine/mine' })
  },

  fill: function (rules, canEdit) {
    this.render(scoring.mergeRules(rules), !!canEdit)
  },

  /** 房规 → 视图：首次加载、加减、开关、恢复默认都走这一处 */
  render: function (rules, canEdit) {
    const patch = {
      rules: rules,
      switches: this.buildSwitches(rules),
      numbers: this.buildNumbers(rules),
      preview: scoring.summarizeRules(rules)
    }
    if (canEdit !== undefined) patch.canEdit = canEdit
    this.setData(patch)
  },

  buildNumbers: function (rules) {
    return NUMBER_DEFS.map(function (d) {
      const lim = scoring.RULE_LIMITS[d.key] || [0, 0]
      return { key: d.key, label: d.label, note: d.note, min: lim[0], max: lim[1], value: rules[d.key] }
    })
  },

  buildSwitches: function (rules) {
    return SWITCH_DEFS.map(function (d) {
      return { key: d.key, label: d.label, note: d.note, value: !!rules[d.key] }
    })
  },

  onSwitch: function (e) {
    if (!this.data.canEdit) return
    const key = e.currentTarget.dataset.key
    const rules = Object.assign({}, this.data.rules)
    rules[key] = !!e.detail.value
    this.render(rules)
  },

  onStep: function (e) {
    if (!this.data.canEdit) return
    const key = e.currentTarget.dataset.key
    const step = Number(e.currentTarget.dataset.step)
    const lim = scoring.RULE_LIMITS[key] || [0, 0]
    const rules = Object.assign({}, this.data.rules)
    rules[key] = Math.max(lim[0], Math.min(lim[1], Number(rules[key]) + step))
    this.render(rules)
  },

  onReset: function () {
    if (!this.data.canEdit) return
    const that = this
    ui.confirm(
      {
        title: '恢复默认',
        content: '回到标准南麻起手雷口径，已记录的分数不变。',
        confirmText: '恢复'
      },
      function () { that.render(scoring.mergeRules({})) }
    )
  },

  onSave: function () {
    if (this.data.ended) return ui.toast('房间已结束，房规不可改')
    if (!this.data.canEdit) return ui.toast('只有房主可以修改房规')
    if (this.data.saving) return
    const that = this
    const rules = this.data.rules
    this.setData({ saving: true })

    const task = this.data.isDefault
      ? Promise.resolve(api.setDefaultRules(rules))
      : api.setRules(this.data.code, rules)

    task
      .then(function () {
        ui.toast(that.data.isDefault ? '默认房规已保存' : '房规已保存')
        setTimeout(function () { wx.navigateBack() }, 600)
      })
      .catch(function (err) {
        that.setData({ saving: false })
        ui.fail(err, '保存失败')
      })
  }
})
