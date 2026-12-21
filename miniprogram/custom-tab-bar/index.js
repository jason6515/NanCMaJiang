Component({
  data: {
    selected: 0,
    list: [
      { path: '/pages/index/index', text: '首页' },
      { path: '/pages/history/history', text: '历史' },
      { path: '/pages/mine/mine', text: '我的' }
    ]
  },

  methods: {
    onTap: function (e) {
      const i = Number(e.currentTarget.dataset.index) || 0
      const item = this.data.list[i]
      if (!item || i === this.data.selected) return
      wx.switchTab({ url: item.path })
    }
  }
})
