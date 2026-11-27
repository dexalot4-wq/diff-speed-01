// Fast drop-in for makefun-diff 1.0.0: the same patch, byte for byte, faster.
//
// The rule (makefun-diff's own header): lines cut after every "\n"; common prefix
// then common suffix kept; between them Myers's greedy search from the first
// lines, furthest-into-old per diagonal, deletion winning ties, no edge pruning,
// every equal run followed as far as it goes; the first path to reach both ends
// is the script. Patch: "makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I",
// hunks "@ os ol ns nl", "=" kept, "-" deleted, "+" inserted, deletions before
// insertions per change run, 3 kept lines of context, runs at most 6 kept lines
// apart share a hunk, a line with no trailing newline written with one plus "%".
//
// Speed: lines are interned to integer ids once (one Map for both texts, so
// equal lines share an id and compare as one integer); the search keeps its
// frontier in Int32Array snapshots (one per edit distance, x+2 with 0 meaning
// "no path") and backtracks them to rebuild the exact greedy script — no
// objects allocated in the search loop, no divide-and-conquer (the path must
// stay exactly the greedy forward path).

const KEEP = 0;
const DEL = 1;
const INS = 2;

/** The case's lines as integer ids, interned through one shared map. */
function tokenizeIds(text, map, idToLine, counts) {
  const ids = [];
  const len = text.length;
  let start = 0;
  while (start < len) {
    const nl = text.indexOf('\n', start);
    let line;
    if (nl === -1) {
      line = text.slice(start);
      start = len;
    } else {
      line = text.slice(start, nl + 1);
      start = nl + 1;
    }
    let id = map.get(line);
    if (id === undefined) {
      id = idToLine.length;
      map.set(line, id);
      idToLine.push(line);
      counts.push(1);
    } else {
      counts[id]++;
    }
    ids.push(id);
  }
  return Int32Array.from(ids);
}

/**
 * A valid edit script's length, by a greedy resync differ: walk both texts,
 * keep equal lines, and at a mismatch take the nearest re-sync (fewest lines
 * dropped on either side, lookahead 32) or drop one line from the side whose
 * line does not come back soon. Every line is kept, deleted or inserted
 * exactly once and keeps are always equal lines, so the count is a true
 * upper bound on the minimal edit distance — and, the cases' edits being
 * local, it lands within a few edits of it.
 *
 * A re-sync is only taken when it is confirmed: the walk continuing just
 * after it — the next lines matching, or a distinctive line matching within
 * two steps on either side, or an adjacent swap (the skipped line reappearing
 * right after the point). Without that, the nearest match is too often a
 * repeated line ("}", an empty line) at the wrong offset, and one wrong
 * re-sync desyncs the whole walk.
 */
function upperBound(a, b, N, M, counts) {
  const L = 32;
  const W = 48;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < N || j < M) {
    if (i < N && j < M && a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (i >= N) {
      edits += M - j;
      break;
    }
    if (j >= M) {
      edits += N - i;
      break;
    }
    // Nearest CONFIRMED re-sync: smallest p + q with a[i+p] === b[j+q]
    // and the walk continuing just after it — the next lines matching, or
    // a distinctive line matching within two steps on either side (a short
    // deletion or insertion may sit right after the point), or the end of
    // a text, or an adjacent swap, where the skipped line reappears at once.
    // Without that, the nearest match is too often a repeated line ("}", an
    // empty line) at the wrong offset, and one wrong re-sync desyncs the
    // whole walk.
    let bp = -1;
    let bq = -1;
    outer: for (let s = 1; s <= 2 * L; s++) {
      const pLo = s - L > 0 ? s - L : 0;
      const pHi = s < L ? s : L;
      for (let p = pLo; p <= pHi; p++) {
        const q = s - p;
        if (i + p >= N || j + q >= M || a[i + p] !== b[j + q]) continue;
        if (i + p + 1 >= N || j + q + 1 >= M) {
          bp = p;
          bq = q;
          break outer;
        }
        let conf = false;
        if (a[i + p + 1] === b[j + q + 1]) conf = true;
        for (let u = 0; u <= 2 && !conf; u++) {
          for (let v = 0; v <= 2 - u && !conf; v++) {
            if (u === 0 && v === 0) continue;
            const x = i + p + 1 + u;
            const y = j + q + 1 + v;
            if (x < N && y < M && a[x] === b[y] && counts[a[x]] <= 8) conf = true;
          }
        }
        if (!conf && p === 1 && q === 0 && b[j + q + 1] === a[i]) conf = true;
        if (!conf && p === 0 && q === 1 && a[i + p + 1] === b[j]) conf = true;
        if (!conf) {
          // Or the re-sync skips nothing the other text still holds nearby:
          // a distinctive skipped line that comes back within 48 lines was
          // a kept line, not a deleted or inserted one.
          conf = true;
          for (let k = 0; k < p && conf; k++) {
            const id = a[i + k];
            if (counts[id] > 8) continue;
            const lim = j + q + 1 + W < M ? j + q + 1 + W : M;
            for (let t = j + q + 1; t < lim; t++) {
              if (b[t] === id) {
                conf = false;
                break;
              }
            }
          }
          for (let k = 0; k < q && conf; k++) {
            const id = b[j + k];
            if (counts[id] > 8) continue;
            const lim = i + p + 1 + W < N ? i + p + 1 + W : N;
            for (let t = i + p + 1; t < lim; t++) {
              if (a[t] === id) {
                conf = false;
                break;
              }
            }
          }
        }
        if (conf) {
          bp = p;
          bq = q;
          break outer;
        }
      }
    }
    if (bp >= 0) {
      edits += bp + bq;
      i += bp;
      j += bq;
      continue;
    }
    // No re-sync nearby (a moved block, say): drop one line. The line that
    // comes back in the other text within 48 lines is a line the other text
    // still holds ahead, so insert from there instead of deleting here —
    // but only when the line is a distinctive one: a line that repeats all
    // through the texts comes back everywhere and says nothing.
    let back = false;
    if (counts[a[i]] <= 8) {
      const lim = j + W < M ? j + W : M;
      for (let t = j + 1; t < lim; t++) {
        if (b[t] === a[i]) {
          back = true;
          break;
        }
      }
    }
    if (back) {
      edits += 1;
      j += 1;
    } else {
      edits += 1;
      i += 1;
    }
  }
  return edits;
}

/**
 * The edit runs of a (ids) into b (ids), in order, as [kind, count] with
 * kind 0 kept, 1 deleted, 2 inserted — exactly the runs makefun-diff's
 * greedy search returns. a and b are the trimmed middles (no common prefix
 * or suffix left); N and M are their lengths.
 *
 * The search is banded: the final path ends on diagonal N - M, and at edit
 * distance d it can only sit on diagonals within (upperBound - d) of it,
 * each edit moving a diagonal by one at most, so diagonals outside that
 * band cannot be on the path and are skipped. Their predecessors sit inside
 * the band too, so every value the band computes is the unbanded value.
 * Should the bound ever prove wrong the search falls back to the full
 * diamond, which is the same search unbanded.
 */
function myers(a, b, N, M, counts) {
  if (N === 0) return M === 0 ? [] : [[INS, M]];
  if (M === 0) return [[DEL, N]];

  // Frontier snapshots: Vs[d] is an Int32Array of d+1 entries, Vs[d][j] the
  // furthest old position x reached on diagonal k = 2j - d after d edits and
  // its snake, stored as x + 2 (0 = no path reached this diagonal).
  const Dub = upperBound(a, b, N, M, counts);
  const kC = N - M;
  const Vs = [];
  let xx = -1;
  let x = -1;
  let y = -1;
  while (x + 1 < N && y + 1 < M && a[x + 1] === b[y + 1]) {
    x++;
    y++;
  }
  const v0 = new Int32Array(1);
  v0[0] = x + 2;
  Vs.push(v0);
  let D = 0;
  let kF = 0;
  if (x + 1 < N || y + 1 < M) {
    let found = false;
    for (let attempt = 0; attempt < 2 && !found; attempt++) {
      const banded = attempt === 0;
      Vs.length = 1;
      const limit = banded ? Dub : N + M;
      outer: for (let d = 1; d <= limit; d++) {
        const prev = Vs[d - 1];
        const cur = new Int32Array(d + 1);
        Vs.push(cur);
        let jLo = 0;
        let jHi = d;
        if (banded) {
          jLo = (2 * d + kC - Dub + 1) >> 1;
          if (jLo < 0) jLo = 0;
          jHi = (kC + Dub) >> 1;
          if (jHi > d) jHi = d;
        }
        if (jLo > jHi) break;
        let k = (jLo << 1) - d;
        let rmS = jLo > 0 ? prev[jLo - 1] : 0;
        for (let j = jLo; j <= jHi; j++, k += 2) {
          const adS = j < d ? prev[j] : 0;
          // A deletion is possible when the (d-1, k-1) path has an old line
          // left; an insertion when the (d-1, k+1) path has a new line left.
          const canR = rmS !== 0 && rmS - 1 < N;
          const canA = adS !== 0 && adS - 2 - k < M;
          // Furthest into the old text wins; a tie goes to the deletion.
          const byD = canR ? rmS - 1 : -2;
          const byI = canA ? adS - 2 : -2;
          rmS = adS;
          if (!canR && !canA) continue;
          xx = byD >= byI ? byD : byI;
          // The snake: every equal line as far as it goes. It may advance
          // while xx + 1 < N and xx + 1 - k < M, so xx < min(N - 1, M - 1 + k).
          const xMax = N - 1 < M - 1 + k ? N - 1 : M - 1 + k;
          while (xx < xMax && a[xx + 1] === b[xx + 1 - k]) xx++;
          cur[j] = xx + 2;
          if (xx + 1 >= N && xx - k + 1 >= M) {
            D = d;
            kF = k;
            found = true;
            break outer;
          }
        }
      }
    }
    if (!found) throw new Error('makefun-diff: the search ended without reaching both ends');
  }

  // Backtrack the snapshots, recomputing each step's choice the same way
  // the forward pass made it, and collect the runs in reverse.
  const rev = [];
  let d = D;
  let k = kF;
  xx = Vs[D][(k + D) >> 1] - 2;
  for (;;) {
    if (d === 0) {
      const keep = xx + 1;
      if (keep > 0) rev.push([KEEP, keep]);
      break;
    }
    const j = (k + d) >> 1;
    const prev = Vs[d - 1];
    const rmS = j > 0 ? prev[j - 1] : 0;
    const adS = j < d ? prev[j] : 0;
    const canR = rmS !== 0 && rmS - 1 < N;
    const canA = adS !== 0 && adS - 2 - k < M;
    const byD = canR ? rmS - 1 : -2;
    const byI = canA ? adS - 2 : -2;
    let prevX;
    let prevK;
    let moveKind;
    let moveX;
    if (byD >= byI) {
      prevX = rmS - 2;
      prevK = k - 1;
      moveKind = DEL;
      moveX = rmS - 1;
    } else {
      prevX = adS - 2;
      prevK = k + 1;
      moveKind = INS;
      moveX = adS - 2;
    }
    const keep = xx - moveX;
    if (keep > 0) rev.push([KEEP, keep]);
    rev.push([moveKind, 1]);
    xx = prevX;
    k = prevK;
    d--;
  }

  // Reverse, merging runs of one kind that touch.
  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const r = rev[i];
    const last = runs.length ? runs[runs.length - 1] : undefined;
    if (last !== undefined && last[0] === r[0]) last[1] += r[1];
    else runs.push([r[0], r[1]]);
  }
  return runs;
}

/** make.fun's own patch of the whole texts, from the runs over them. */
function buildPatch(A, B, idToLine, n, m, runs, oldBare, newBare) {
  // The change runs: stretches of deletions and insertions between keeps.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (let ri = 0; ri < runs.length; ri++) {
    const kind = runs[ri][0];
    const count = runs[ri][1];
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes.length ? changes[changes.length - 1] : undefined;
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DEL) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 6 kept lines apart share one.
  const hunks = [];
  for (let ci = 0; ci < changes.length; ci++) {
    const c = changes[ci];
    const h = hunks.length ? hunks[hunks.length - 1] : undefined;
    const prev = h ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 6) h.push(c);
    else hunks.push([c]);
  }

  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  const nLast = n - 1;
  const mLast = m - 1;
  for (let hi = 0; hi < hunks.length; hi++) {
    const h = hunks[hi];
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - 3);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(3, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (let ci = 0; ci < h.length; ci++) {
      const c = h[ci];
      for (; at < c.o; at++) {
        const line = idToLine[A[at]];
        out.push(at === nLast && oldBare ? `=${line}\n%\n` : `=${line}`);
      }
      for (let i = 0; i < c.dels; i++) {
        const line = idToLine[A[c.o + i]];
        out.push(c.o + i === nLast && oldBare ? `-${line}\n%\n` : `-${line}`);
      }
      for (let i = 0; i < c.ins; i++) {
        const line = idToLine[B[c.p + i]];
        out.push(c.p + i === mLast && newBare ? `+${line}\n%\n` : `+${line}`);
      }
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) {
      const line = idToLine[A[at]];
      out.push(at === nLast && oldBare ? `=${line}\n%\n` : `=${line}`);
    }
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input, faster. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const oldText = input.old;
  const newText = input.new;
  const map = new Map();
  const idToLine = [];
  const counts = [];
  const A = tokenizeIds(oldText, map, idToLine, counts);
  const B = tokenizeIds(newText, map, idToLine, counts);
  const n = A.length;
  const m = B.length;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && A[prefix] === B[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && A[n - 1 - suffix] === B[m - 1 - suffix]) suffix++;
  const N = n - prefix - suffix;
  const M = m - prefix - suffix;
  const midRuns = myers(A.subarray(prefix, n - suffix), B.subarray(prefix, m - suffix), N, M, counts);

  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  for (let i = 0; i < midRuns.length; i++) runs.push(midRuns[i]);
  if (suffix > 0) runs.push([KEEP, suffix]);

  const oldBare = n > 0 && oldText.charCodeAt(oldText.length - 1) !== 10;
  const newBare = m > 0 && newText.charCodeAt(newText.length - 1) !== 10;
  return buildPatch(A, B, idToLine, n, m, runs, oldBare, newBare);
}
