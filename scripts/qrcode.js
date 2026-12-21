/**
 * 轻量二维码编码器（字节模式，纠错等级 M，版本 1–6）
 *
 * 用途：邀请好友入座时在本地画二维码，不依赖云函数与第三方接口。
 * 载荷是 ncmj://join/839201 这类短文本，版本 2–3 足够。
 *
 * 只实现用得到的最小集合：
 *   - 字节模式（UTF-8）
 *   - 纠错等级 M
 *   - 版本 1–6（最多 106 字节）
 *   - 8 种掩码 + 罚分选优
 */

const EXP = new Array(512)
const LOG = new Array(256)
;(function initGF() {
  let x = 1
  for (let i = 0; i < 255; i++) {
    EXP[i] = x
    LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]
})()

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0
  return EXP[LOG[a] + LOG[b]]
}

function polyMul(a, b) {
  const out = new Array(a.length + b.length - 1).fill(0)
  for (let i = 0; i < a.length; i++) {
    if (!a[i]) continue
    for (let j = 0; j < b.length; j++) out[i + j] ^= gfMul(a[i], b[j])
  }
  return out
}

function genPoly(n) {
  let poly = [1]
  for (let i = 0; i < n; i++) poly = polyMul(poly, [1, EXP[i]])
  return poly
}

function rsEncode(data, ecLen) {
  const gen = genPoly(ecLen)
  const res = new Array(ecLen).fill(0)
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ res[0]
    res.shift()
    res.push(0)
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j++) res[j] ^= gfMul(gen[j + 1], factor)
    }
  }
  return res
}

/* 版本表：纠错 M，blocks = [每块数据码字数, 块数] */
const VERSIONS = {
  1: { ec: 10, blocks: [[16, 1]], align: [] },
  2: { ec: 16, blocks: [[28, 1]], align: [6, 18] },
  3: { ec: 26, blocks: [[44, 1]], align: [6, 22] },
  4: { ec: 18, blocks: [[32, 2]], align: [6, 26] },
  5: { ec: 24, blocks: [[43, 2]], align: [6, 30] },
  6: { ec: 16, blocks: [[27, 4]], align: [6, 34] }
}

function utf8Bytes(str) {
  const out = []
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00)
        i++
      }
    }
    if (code < 0x80) out.push(code)
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 63))
    else if (code < 0x10000) {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63))
    } else {
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 63),
        0x80 | ((code >> 6) & 63),
        0x80 | (code & 63)
      )
    }
  }
  return out
}

function dataCapacity(version) {
  const v = VERSIONS[version]
  return v.blocks.reduce(function (sum, b) { return sum + b[0] * b[1] }, 0)
}

function pickVersion(byteLen) {
  for (let v = 1; v <= 6; v++) {
    if (byteLen <= dataCapacity(v) - 2) return v
  }
  return 0
}

function buildCodewords(bytes, version) {
  const cap = dataCapacity(version)
  const bits = []
  function push(val, len) {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1)
  }
  push(4, 4) // 字节模式
  push(bytes.length, 8)
  for (let i = 0; i < bytes.length; i++) push(bytes[i], 8)

  const totalBits = cap * 8
  let term = Math.min(4, totalBits - bits.length)
  for (let i = 0; i < term; i++) bits.push(0)
  while (bits.length % 8 !== 0) bits.push(0)

  const data = []
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j]
    data.push(b)
  }
  const pads = [0xec, 0x11]
  let p = 0
  while (data.length < cap) data.push(pads[p++ % 2])

  // 分块 + 纠错 + 交织
  const spec = VERSIONS[version]
  const blocks = []
  let offset = 0
  spec.blocks.forEach(function (b) {
    for (let k = 0; k < b[1]; k++) {
      const chunk = data.slice(offset, offset + b[0])
      offset += b[0]
      blocks.push({ data: chunk, ec: rsEncode(chunk, spec.ec) })
    }
  })

  const out = []
  const maxData = Math.max.apply(null, blocks.map(function (b) { return b.data.length }))
  for (let i = 0; i < maxData; i++) {
    blocks.forEach(function (b) {
      if (i < b.data.length) out.push(b.data[i])
    })
  }
  for (let i = 0; i < spec.ec; i++) {
    blocks.forEach(function (b) { out.push(b.ec[i]) })
  }
  return out
}

const EC_M_BITS = 0 // 纠错等级 M 的格式位

function formatBits(mask) {
  const data = (EC_M_BITS << 3) | mask
  let rem = data
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >> 9) * 0x537)
  return ((data << 10) | rem) ^ 0x5412
}

function makeMatrix(version) {
  const size = version * 4 + 17
  const modules = []
  const func = []
  for (let r = 0; r < size; r++) {
    modules.push(new Array(size).fill(false))
    func.push(new Array(size).fill(false))
  }

  function set(r, c, dark) {
    modules[r][c] = !!dark
    func[r][c] = true
  }

  function drawFinder(row, col) {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = row + r
        const cc = col + c
        if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue
        const dark =
          r >= 0 && r <= 6 && c >= 0 && c <= 6 &&
          (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4))
        set(rr, cc, dark)
      }
    }
  }

  drawFinder(0, 0)
  drawFinder(0, size - 7)
  drawFinder(size - 7, 0)

  for (let i = 8; i < size - 8; i++) {
    set(6, i, i % 2 === 0)
    set(i, 6, i % 2 === 0)
  }

  const align = VERSIONS[version].align
  for (let i = 0; i < align.length; i++) {
    for (let j = 0; j < align.length; j++) {
      const row = align[i]
      const col = align[j]
      if (
        (row === 6 && col === 6) ||
        (row === 6 && col === size - 7) ||
        (row === size - 7 && col === 6)
      ) continue
      for (let r = -2; r <= 2; r++) {
        for (let c = -2; c <= 2; c++) {
          const dark = Math.max(Math.abs(r), Math.abs(c)) !== 1
          set(row + r, col + c, dark)
        }
      }
    }
  }

  // 预留格式信息区（先占位，最后写真正的位）
  for (let i = 0; i < 9; i++) {
    if (!func[8][i]) set(8, i, false)
    if (!func[i][8]) set(i, 8, false)
  }
  for (let i = 0; i < 8; i++) {
    if (!func[8][size - 1 - i]) set(8, size - 1 - i, false)
    if (!func[size - 1 - i][8]) set(size - 1 - i, 8, false)
  }
  set(size - 8, 8, true) // 固定黑点

  return { size: size, modules: modules, func: func, set: set }
}

const MASKS = [
  function (r, c) { return (r + c) % 2 === 0 },
  function (r) { return r % 2 === 0 },
  function (r, c) { return c % 3 === 0 },
  function (r, c) { return (r + c) % 3 === 0 },
  function (r, c) { return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0 },
  function (r, c) { return ((r * c) % 2) + ((r * c) % 3) === 0 },
  function (r, c) { return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0 },
  function (r, c) { return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0 }
]

function placeData(grid, codewords) {
  const size = grid.size
  let bitIdx = 0
  let dir = -1
  let row = size - 1
  const total = codewords.length * 8

  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--
    for (;;) {
      for (let k = 0; k < 2; k++) {
        const cc = col - k
        if (!grid.func[row][cc]) {
          let dark = false
          if (bitIdx < total) {
            const byte = codewords[bitIdx >> 3]
            dark = ((byte >> (7 - (bitIdx & 7))) & 1) === 1
            bitIdx++
          }
          grid.modules[row][cc] = dark
        }
      }
      row += dir
      if (row < 0 || row >= size) {
        row -= dir
        dir = -dir
        break
      }
    }
  }
}

function applyMask(grid, mask) {
  const fn = MASKS[mask]
  for (let r = 0; r < grid.size; r++) {
    for (let c = 0; c < grid.size; c++) {
      if (!grid.func[r][c] && fn(r, c)) grid.modules[r][c] = !grid.modules[r][c]
    }
  }
}

function drawFormat(grid, mask) {
  const bits = formatBits(mask)
  const size = grid.size
  const m = grid.modules
  const get = function (i) { return ((bits >> i) & 1) === 1 }

  // 第一份：左上（竖向 col 8 一段 + 横向 row 8 一段）
  for (let i = 0; i <= 5; i++) m[i][8] = get(i)
  m[7][8] = get(6)
  m[8][8] = get(7)
  m[8][7] = get(8)
  for (let i = 9; i < 15; i++) m[8][14 - i] = get(i)

  // 第二份：右上（row 8 靠右）+ 左下（col 8 靠下）
  for (let i = 0; i < 8; i++) m[8][size - 1 - i] = get(i)
  for (let i = 8; i < 15; i++) m[size - 15 + i][8] = get(i)
  m[size - 8][8] = true
}

function penalty(modules, size) {
  let score = 0

  for (let r = 0; r < size; r++) {
    let run = 1
    for (let c = 1; c < size; c++) {
      if (modules[r][c] === modules[r][c - 1]) run++
      else {
        if (run >= 5) score += 3 + (run - 5)
        run = 1
      }
    }
    if (run >= 5) score += 3 + (run - 5)
  }
  for (let c = 0; c < size; c++) {
    let run = 1
    for (let r = 1; r < size; r++) {
      if (modules[r][c] === modules[r - 1][c]) run++
      else {
        if (run >= 5) score += 3 + (run - 5)
        run = 1
      }
    }
    if (run >= 5) score += 3 + (run - 5)
  }

  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = modules[r][c]
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        score += 3
      }
    }
  }

  const pattern = [true, false, true, true, true, false, true, false, false, false, false]
  const patternRev = pattern.slice().reverse()
  function matchAt(get, start, len) {
    for (let i = 0; i < len; i++) {
      if (get(start + i) !== pattern[i]) return false
    }
    return true
  }
  function matchRev(get, start, len) {
    for (let i = 0; i < len; i++) {
      if (get(start + i) !== patternRev[i]) return false
    }
    return true
  }

  for (let r = 0; r < size; r++) {
    for (let c = 0; c + 11 <= size; c++) {
      const get = function (i) { return modules[r][c + i] }
      if (matchAt(get, 0, 11) || matchRev(get, 0, 11)) score += 40
    }
  }
  for (let c = 0; c < size; c++) {
    for (let r = 0; r + 11 <= size; r++) {
      const get = function (i) { return modules[r + i][c] }
      if (matchAt(get, 0, 11) || matchRev(get, 0, 11)) score += 40
    }
  }

  let dark = 0
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) if (modules[r][c]) dark++
  }
  const total = size * size
  const ratio = (dark * 100) / total
  score += Math.floor(Math.abs(ratio - 50) / 5) * 10

  return score
}

function cloneGrid(grid) {
  return {
    size: grid.size,
    modules: grid.modules.map(function (row) { return row.slice() }),
    func: grid.func
  }
}

/**
 * @param {string} text
 * @param {object} [opts] { version, mask }
 * @returns {{size:number, modules:boolean[][], version:number, mask:number}}
 */
function encode(text, opts) {
  const o = opts || {}
  const bytes = utf8Bytes(String(text))
  const version = o.version || pickVersion(bytes.length)
  if (!version) throw new Error('内容过长，无法生成二维码')

  const codewords = buildCodewords(bytes, version)
  const base = makeMatrix(version)
  placeData(base, codewords)

  let best = null
  const masks = o.mask === undefined ? [0, 1, 2, 3, 4, 5, 6, 7] : [o.mask]
  masks.forEach(function (mask) {
    const grid = cloneGrid(base)
    applyMask(grid, mask)
    drawFormat(grid, mask)
    const score = penalty(grid.modules, grid.size)
    if (!best || score < best.score) best = { grid: grid, score: score, mask: mask }
  })

  return {
    size: best.grid.size,
    modules: best.grid.modules,
    version: version,
    mask: best.mask
  }
}

module.exports = { encode: encode }
