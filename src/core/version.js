// dpkg-style version comparison.
//
// The index may carry several stanzas with the same Package: and different
// Version: (like Debian's Packages). A first-match consumer resolves
// `install <name>` to whichever stanza comes first, so entries are sorted
// newest-first per name. Doing that correctly means comparing versions the
// same way the client's own comparator does, so this is a faithful port of
// the Debian `verrevcmp` algorithm (the logic the reference generator uses).
//
// A version is [epoch:]upstream[-revision]; a missing revision reads as "0".

/** Per-character sort weight; digits sort first, then letters, then the rest. */
export function verOrder(c) {
  if (c === '' || c === undefined) return 0;
  const o = c.charCodeAt(0);
  if (o >= 48 && o <= 57) return 0; // digit
  if ((o >= 65 && o <= 90) || (o >= 97 && o <= 122)) return o; // letter
  if (c === '~') return -1;
  return o + 256;
}

const isDigit = (c) => c !== undefined && c >= '0' && c <= '9';

/** Compare the non-numeric-and-numeric runs of two strings, Debian style. */
export function verrevcmp(a, b) {
  let i = 0;
  let j = 0;
  const la = a.length;
  const lb = b.length;
  while (i < la || j < lb) {
    let firstDiff = 0;
    while ((i < la && !isDigit(a[i])) || (j < lb && !isDigit(b[j]))) {
      const ac = verOrder(i < la ? a[i] : '');
      const bc = verOrder(j < lb ? b[j] : '');
      if (ac !== bc) return ac - bc;
      if (i < la) i += 1;
      if (j < lb) j += 1;
    }
    while (i < la && a[i] === '0') i += 1;
    while (j < lb && b[j] === '0') j += 1;
    while (i < la && j < lb && isDigit(a[i]) && isDigit(b[j])) {
      if (!firstDiff) firstDiff = a.charCodeAt(i) - b.charCodeAt(j);
      i += 1;
      j += 1;
    }
    if (i < la && isDigit(a[i])) return 1;
    if (j < lb && isDigit(b[j])) return -1;
    if (firstDiff) return firstDiff;
  }
  return 0;
}

/** Split a version into [epoch, upstream, revision]. */
export function verSplit(v) {
  let up;
  let rev;
  const dash = v.lastIndexOf('-');
  if (dash >= 0) {
    up = v.slice(0, dash);
    rev = v.slice(dash + 1);
  } else {
    up = v;
    rev = '0';
  }
  let epn = 0;
  const colon = up.indexOf(':');
  if (colon >= 0) {
    const ep = up.slice(0, colon);
    up = up.slice(colon + 1);
    /* Mirror Python int(ep): optional sign, digits with optional single '_'
     * separators between digits, surrounding whitespace tolerated; anything
     * else (e.g. "0874.a", "2Y17", "") is not an integer -> epoch 0.
     * Note: unlike a bare /^[0-9]+$/, this accepts "+63". */
    if (/^\s*[+-]?[0-9]+(?:_[0-9]+)*\s*$/.test(ep)) epn = Number.parseInt(ep.replace(/_/g, ''), 10);
  }
  return [epn, up, rev];
}

/** Compare two dpkg versions: negative, zero or positive like strcmp. */
export function vercmp(a, b) {
  const [ae, au, ar] = verSplit(a);
  const [be, bu, br] = verSplit(b);
  if (ae !== be) return ae < be ? -1 : 1;
  let r = verrevcmp(au, bu);
  if (r) return r < 0 ? -1 : 1;
  r = verrevcmp(ar, br);
  return r === 0 ? 0 : r < 0 ? -1 : 1;
}

/**
 * Sort comparator for index stanzas: name ascending, then version DESCENDING
 * (newest first). A first-match lookup by name therefore yields the newest.
 */
export function entryOrder(x, y) {
  if (x.name !== y.name) return x.name < y.name ? -1 : 1;
  return vercmp(y.version, x.version);
}