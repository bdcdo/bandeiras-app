// Decodificador DEFLATE (RFC 1951) síncrono, adaptado de tiny-inflate
// (MIT, Devon Govett, a partir do tinf de Joergen Ibsen). Serve para guardar
// os textos do catálogo comprimidos no bundle do cliente.

class Tree {
  table = new Uint16Array(16);
  trans = new Uint16Array(288);
}

interface State {
  source: Uint8Array;
  sourceIndex: number;
  tag: number;
  bitcount: number;
  dest: number[];
}

const fixedLiteralTree = new Tree();
const fixedDistanceTree = new Tree();
const lengthBits = new Uint8Array(30);
const lengthBase = new Uint16Array(30);
const distBits = new Uint8Array(30);
const distBase = new Uint16Array(30);
const codeLengthOrder = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const codeTree = new Tree();
const lengths = new Uint8Array(288 + 32);
const offsets = new Uint16Array(16);

function buildBitsBase(bits: Uint8Array, base: Uint16Array, delta: number, first: number) {
  for (let i = 0; i < delta; i++) bits[i] = 0;
  for (let i = 0; i < 30 - delta; i++) bits[i + delta] = (i / delta) | 0;
  for (let sum = first, i = 0; i < 30; i++) {
    base[i] = sum;
    sum += 1 << bits[i];
  }
}

buildBitsBase(lengthBits, lengthBase, 4, 3);
buildBitsBase(distBits, distBase, 2, 1);
// O código de comprimento 285 vale 258, sem bits extras.
lengthBits[28] = 0;
lengthBase[28] = 258;

(function buildFixedTrees() {
  const lt = fixedLiteralTree;
  lt.table[7] = 24;
  lt.table[8] = 152;
  lt.table[9] = 112;
  for (let i = 0; i < 24; i++) lt.trans[i] = 256 + i;
  for (let i = 0; i < 144; i++) lt.trans[24 + i] = i;
  for (let i = 0; i < 8; i++) lt.trans[24 + 144 + i] = 280 + i;
  for (let i = 0; i < 112; i++) lt.trans[24 + 144 + 8 + i] = 144 + i;
  fixedDistanceTree.table[5] = 32;
  for (let i = 0; i < 32; i++) fixedDistanceTree.trans[i] = i;
})();

function buildTree(t: Tree, codeLengths: Uint8Array, off: number, num: number) {
  t.table.fill(0);
  for (let i = 0; i < num; i++) t.table[codeLengths[off + i]]++;
  t.table[0] = 0;
  for (let sum = 0, i = 0; i < 16; i++) {
    offsets[i] = sum;
    sum += t.table[i];
  }
  for (let i = 0; i < num; i++) {
    if (codeLengths[off + i]) t.trans[offsets[codeLengths[off + i]]++] = i;
  }
}

function refill(d: State) {
  while (d.bitcount < 24) {
    d.tag |= (d.source[d.sourceIndex++] ?? 0) << d.bitcount;
    d.bitcount += 8;
  }
}

function readBits(d: State, num: number, base: number): number {
  if (!num) return base;
  refill(d);
  const val = d.tag & (0xffff >>> (16 - num));
  d.tag >>>= num;
  d.bitcount -= num;
  return val + base;
}

function decodeSymbol(d: State, t: Tree): number {
  refill(d);
  let sum = 0;
  let cur = 0;
  let len = 0;
  let tag = d.tag;
  do {
    cur = 2 * cur + (tag & 1);
    tag >>>= 1;
    ++len;
    sum += t.table[len];
    cur -= t.table[len];
  } while (cur >= 0);
  d.tag = tag;
  d.bitcount -= len;
  return t.trans[sum + cur];
}

function decodeTrees(d: State, lt: Tree, dt: Tree) {
  const hlit = readBits(d, 5, 257);
  const hdist = readBits(d, 5, 1);
  const hclen = readBits(d, 4, 4);
  lengths.fill(0, 0, 19);
  for (let i = 0; i < hclen; i++) lengths[codeLengthOrder[i]] = readBits(d, 3, 0);
  buildTree(codeTree, lengths, 0, 19);

  for (let num = 0; num < hlit + hdist; ) {
    const sym = decodeSymbol(d, codeTree);
    if (sym === 16) {
      const prev = lengths[num - 1];
      for (let n = readBits(d, 2, 3); n; --n) lengths[num++] = prev;
    } else if (sym === 17) {
      for (let n = readBits(d, 3, 3); n; --n) lengths[num++] = 0;
    } else if (sym === 18) {
      for (let n = readBits(d, 7, 11); n; --n) lengths[num++] = 0;
    } else {
      lengths[num++] = sym;
    }
  }
  buildTree(lt, lengths, 0, hlit);
  buildTree(dt, lengths, hlit, hdist);
}

function inflateBlockData(d: State, lt: Tree, dt: Tree) {
  for (;;) {
    let sym = decodeSymbol(d, lt);
    if (sym === 256) return;
    if (sym < 256) {
      d.dest.push(sym);
      continue;
    }
    sym -= 257;
    const length = readBits(d, lengthBits[sym], lengthBase[sym]);
    const dist = decodeSymbol(d, dt);
    const start = d.dest.length - readBits(d, distBits[dist], distBase[dist]);
    if (start < 0) throw new Error("DEFLATE inválido: distância antes do início.");
    for (let i = start; i < start + length; i++) d.dest.push(d.dest[i]);
  }
}

function inflateStoredBlock(d: State) {
  // Devolve os bytes inteiros que já estavam no acumulador de bits.
  while (d.bitcount > 8) {
    d.sourceIndex--;
    d.bitcount -= 8;
  }
  const i = d.sourceIndex;
  const length = d.source[i] | (d.source[i + 1] << 8);
  const inverse = d.source[i + 2] | (d.source[i + 3] << 8);
  if (length !== (~inverse & 0xffff)) throw new Error("DEFLATE inválido: bloco sem compressão.");
  d.sourceIndex += 4;
  for (let n = 0; n < length; n++) d.dest.push(d.source[d.sourceIndex++]);
  d.tag = 0;
  d.bitcount = 0;
}

/** Descompacta DEFLATE bruto (sem cabeçalho zlib/gzip). */
export function inflateRaw(source: Uint8Array): Uint8Array {
  const d: State = { source, sourceIndex: 0, tag: 0, bitcount: 0, dest: [] };
  let final = 0;
  do {
    final = readBits(d, 1, 0);
    const type = readBits(d, 2, 0);
    if (type === 0) {
      inflateStoredBlock(d);
    } else if (type === 1) {
      inflateBlockData(d, fixedLiteralTree, fixedDistanceTree);
    } else if (type === 2) {
      const lt = new Tree();
      const dt = new Tree();
      decodeTrees(d, lt, dt);
      inflateBlockData(d, lt, dt);
    } else {
      throw new Error("DEFLATE inválido: tipo de bloco.");
    }
  } while (!final);
  return Uint8Array.from(d.dest);
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function base64ToBytes(text: string): Uint8Array {
  const clean = text.replace(/=+$/, "");
  const out = new Uint8Array((clean.length * 3) >> 2);
  let buffer = 0;
  let bits = 0;
  let j = 0;
  for (let i = 0; i < clean.length; i++) {
    const value = BASE64.indexOf(clean[i]);
    if (value < 0) throw new Error("Base64 inválido.");
    buffer = ((buffer << 6) | value) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[j++] = (buffer >> bits) & 0xff;
    }
  }
  return out;
}

/** Texto UTF-8 guardado como DEFLATE bruto em base64. */
export function unpackText(packed: string): string {
  return new TextDecoder().decode(inflateRaw(base64ToBytes(packed)));
}
