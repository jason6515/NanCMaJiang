function pad(n) {
  return n < 10 ? '0' + n : '' + n
}

function timeText(ts) {
  if (!ts) return ''
  const d = new Date(ts)
  const now = new Date()
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  if (sameDay) return '今天 ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
  return pad(d.getMonth() + 1) + '/' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
}

function signed(n) {
  const v = Math.round(n)
  if (v > 0) return '+' + v
  return '' + v
}

/** 列宽只放得下 5 个字：超出截断，没有名字就是空位 */
function shortNick(nick) {
  const n = String(nick || '').trim()
  if (!n) return '空位'
  return n.length > 5 ? n.slice(0, 5) : n
}

module.exports = {
  timeText: timeText,
  signed: signed,
  shortNick: shortNick
}
