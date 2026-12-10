/* =====================================================================
   RG 06 — Planilha igual ao Excel
   Desenha uma aba do RG 06 exatamente como no Excel (larguras, alturas,
   células mescladas, cores, bordas, formato dos números e regras de cor)
   e calcula as fórmulas (SOMA, MÉDIA, SEERRO, + - * / ...).

   O desenho vem de assets/rg06_molde.json (gerado do Excel por
   gerar_rg06_planilha.py). Os valores digitados ficam no Firestore
   (indicadores_rg06/planilha-<aba>), o resto é calculado aqui.

   Uso:
     const p = criarPlanilha(elemento, molde.abas['001'], {
       valores, larguras, podeEditar, podeAjustarColunas,
       aoMudarValor(ref, valor), aoMudarLarguras(mapa)
     });
     p.atualizarValores(novos)   // quando chega dado novo do Firestore
   ===================================================================== */

// ------------------------------------------------------------ endereços
export function colNum(L) { let n = 0; for (const ch of L) n = n * 26 + (ch.charCodeAt(0) - 64); return n; }
export function colLetra(n) { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
export function lerRef(ref) {
  const m = /^\$?([A-Z]+)\$?(\d+)$/.exec(String(ref).toUpperCase());
  return m ? { c: colNum(m[1]), r: parseInt(m[2], 10) } : null;
}
function faixa(txt) {
  const [a, b] = String(txt).split(':');
  const p1 = lerRef(a), p2 = lerRef(b || a);
  return { c1: Math.min(p1.c, p2.c), r1: Math.min(p1.r, p2.r), c2: Math.max(p1.c, p2.c), r2: Math.max(p1.r, p2.r) };
}
function dentro(f, c, r) { return c >= f.c1 && c <= f.c2 && r >= f.r1 && r <= f.r2; }

// ------------------------------------------------------------ erros do Excel
class ErroXL { constructor(t) { this.t = t; } toString() { return this.t; } }
const DIV0 = new ErroXL('#DIV/0!'), VALOR = new ErroXL('#VALUE!'), NOME = new ErroXL('#NAME?'), REF = new ErroXL('#REF!');
const ehErro = v => v instanceof ErroXL;

// ------------------------------------------------------------ fórmulas
function tokens(f) {
  const out = []; let i = 0;
  while (i < f.length) {
    const ch = f[i];
    if (ch === ' ') { i++; continue; }
    if (ch === '"') { let j = i + 1, s = ''; while (j < f.length) { if (f[j] === '"') { if (f[j + 1] === '"') { s += '"'; j += 2; continue; } break; } s += f[j++]; } out.push({ t: 'str', v: s }); i = j + 1; continue; }
    let m = /^(\d+(\.\d+)?([eE][+-]?\d+)?%?)/.exec(f.slice(i));
    if (m && !/^[A-Z]/i.test(f[i])) { let v = parseFloat(m[1]); if (m[1].endsWith('%')) v /= 100; out.push({ t: 'num', v }); i += m[1].length; continue; }
    m = /^(\$?[A-Z]{1,3}\$?\d+(:\$?[A-Z]{1,3}\$?\d+)?)/i.exec(f.slice(i));
    if (m && !/^[A-Z.]+\(/i.test(f.slice(i, i + m[1].length + 1).replace(/\d+$/, ''))) {
      // é referência só se não for nome de função (ex.: LOG10( )
      const depois = f[i + m[1].length];
      if (depois !== '(') { out.push({ t: 'ref', v: m[1].replace(/\$/g, '').toUpperCase() }); i += m[1].length; continue; }
    }
    m = /^([A-Z][A-Z0-9._]*)\s*\(/i.exec(f.slice(i));
    if (m) { out.push({ t: 'fn', v: m[1].toUpperCase() }); i += m[0].length; continue; }
    m = /^(TRUE|FALSE|VERDADEIRO|FALSO)\b/i.exec(f.slice(i));
    if (m) { out.push({ t: 'bool', v: /^(TRUE|VERDADEIRO)$/i.test(m[1]) }); i += m[1].length; continue; }
    m = /^(<=|>=|<>|[-+*/^&=<>(),;:])/.exec(f.slice(i));
    if (m) { out.push({ t: 'op', v: m[1] === ';' ? ',' : m[1] }); i += m[1].length; continue; }
    throw new Error('não entendi a fórmula perto de: ' + f.slice(i, i + 10));
  }
  return out;
}

function analisar(f) {
  const tk = tokens(f); let p = 0;
  const olha = () => tk[p], anda = () => tk[p++];
  const eh = (t, v) => tk[p] && tk[p].t === t && (v === undefined || tk[p].v === v);
  function comp() { let a = conc(); while (eh('op') && ['=', '<>', '<', '>', '<=', '>='].includes(olha().v)) { const o = anda().v; a = { k: 'bin', o, a, b: conc() }; } return a; }
  function conc() { let a = soma(); while (eh('op', '&')) { anda(); a = { k: 'bin', o: '&', a, b: soma() }; } return a; }
  function soma() { let a = mult(); while (eh('op') && ['+', '-'].includes(olha().v)) { const o = anda().v; a = { k: 'bin', o, a, b: mult() }; } return a; }
  function mult() { let a = pot(); while (eh('op') && ['*', '/'].includes(olha().v)) { const o = anda().v; a = { k: 'bin', o, a, b: pot() }; } return a; }
  function pot() { let a = un(); while (eh('op', '^')) { anda(); a = { k: 'bin', o: '^', a, b: un() }; } return a; }
  function un() { if (eh('op', '-')) { anda(); return { k: 'neg', a: un() }; } if (eh('op', '+')) { anda(); return un(); } return prim(); }
  function prim() {
    const t = anda();
    if (!t) throw new Error('fórmula incompleta');
    if (t.t === 'num') return { k: 'num', v: t.v };
    if (t.t === 'str') return { k: 'str', v: t.v };
    if (t.t === 'bool') return { k: 'bool', v: t.v };
    if (t.t === 'ref') return t.v.includes(':') ? { k: 'faixa', v: t.v } : { k: 'ref', v: t.v };
    if (t.t === 'fn') {
      const args = [];
      if (!eh('op', ')')) { args.push(comp()); while (eh('op', ',')) { anda(); args.push(eh('op', ',') || eh('op', ')') ? { k: 'vazio' } : comp()); } }
      if (!eh('op', ')')) throw new Error('faltou fechar parêntese');
      anda();
      return { k: 'fn', n: t.v, args };
    }
    if (t.t === 'op' && t.v === '(') { const e = comp(); if (!eh('op', ')')) throw new Error('faltou fechar parêntese'); anda(); return e; }
    throw new Error('não esperava ' + t.v);
  }
  const arv = comp();
  if (p < tk.length) throw new Error('sobrou ' + tk[p].v);
  return arv;
}

function num(v) {
  if (ehErro(v)) return v;
  if (v === null || v === undefined || v === '') return 0;
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'object' && 'd' in v) return v.d;
  const s = String(v).trim().replace(',', '.');
  if (s !== '' && !isNaN(Number(s))) return Number(s);
  return VALOR;
}
function numerosDe(lista, contarTexto) {
  // SOMA/MÉDIA: em faixa, ignora texto e vazio; argumento direto que é texto-número conta
  const out = [];
  for (const it of lista) {
    if (it.faixa) { for (const v of it.vals) { if (ehErro(v)) return v; if (typeof v === 'number') out.push(v); else if (v && typeof v === 'object' && 'd' in v) out.push(v.d); else if (typeof v === 'boolean' && contarTexto) out.push(v ? 1 : 0); } }
    else { const v = it.v; if (ehErro(v)) return v; if (v === null || v === undefined || v === '') continue; const n = num(v); if (ehErro(n)) return n; out.push(n); }
  }
  return out;
}

const FUNCOES = {
  SUM: a => { const n = numerosDe(a); return ehErro(n) ? n : n.reduce((x, y) => x + y, 0); },
  AVERAGE: a => { const n = numerosDe(a); if (ehErro(n)) return n; return n.length ? n.reduce((x, y) => x + y, 0) / n.length : DIV0; },
  MIN: a => { const n = numerosDe(a); if (ehErro(n)) return n; return n.length ? Math.min(...n) : 0; },
  MAX: a => { const n = numerosDe(a); if (ehErro(n)) return n; return n.length ? Math.max(...n) : 0; },
  COUNT: a => { let c = 0; for (const it of a) { const vs = it.faixa ? it.vals : [it.v]; for (const v of vs) if (typeof v === 'number' || (v && typeof v === 'object' && 'd' in v)) c++; } return c; },
  COUNTA: a => { let c = 0; for (const it of a) { const vs = it.faixa ? it.vals : [it.v]; for (const v of vs) if (v !== null && v !== undefined && v !== '') c++; } return c; },
  ABS: a => { const n = num(a[0].v); return ehErro(n) ? n : Math.abs(n); },
  ROUND: a => { const n = num(a[0].v), d = num(a[1] ? a[1].v : 0); if (ehErro(n)) return n; const f = Math.pow(10, d); return Math.round(n * f) / f; },
};
FUNCOES.SOMA = FUNCOES.SUM; FUNCOES.MEDIA = FUNCOES.AVERAGE; FUNCOES['MÉDIA'] = FUNCOES.AVERAGE;

function comparar(a, b) {
  const na = typeof a === 'number', nb = typeof b === 'number';
  if (na && nb) return a - b;
  if (na) return -1; if (nb) return 1;
  return String(a ?? '').toLowerCase().localeCompare(String(b ?? '').toLowerCase());
}

// ------------------------------------------------------------ motor de cálculo de uma aba
function criarMotor(aba, valoresRef) {
  const arvores = {}, cache = {}, calculando = new Set();
  for (const [ref, c] of Object.entries(aba.celulas)) {
    if (c.f !== undefined) { try { arvores[ref] = analisar(c.f); } catch (e) { arvores[ref] = { k: 'erro', e: NOME }; } }
  }
  function bruto(ref) {
    if (arvores[ref]) return calcular(ref);
    const v = valoresRef.v[ref];
    return v === undefined ? null : v;
  }
  function calcular(ref) {
    if (ref in cache) return cache[ref];
    if (calculando.has(ref)) return REF;
    calculando.add(ref);
    let v;
    try { v = av(arvores[ref]); } catch (e) { v = VALOR; }
    if (v && typeof v === 'object' && !ehErro(v) && 'd' in v) v = v.d;
    calculando.delete(ref);
    cache[ref] = v;
    return v;
  }
  function valsFaixa(txt) {
    const f = faixa(txt), out = [];
    for (let r = f.r1; r <= f.r2; r++) for (let c = f.c1; c <= f.c2; c++) out.push(bruto(colLetra(c) + r));
    return out;
  }
  function av(n) {
    switch (n.k) {
      case 'num': case 'str': case 'bool': return n.v;
      case 'vazio': return null;
      case 'erro': return n.e;
      case 'ref': { const v = bruto(n.v); return v === null ? 0 : v; }
      case 'faixa': return valsFaixa(n.v)[0] ?? 0;
      case 'neg': { const x = num(av(n.a)); return ehErro(x) ? x : -x; }
      case 'bin': {
        const a = av(n.a), b = av(n.b);
        if (ehErro(a)) return a; if (ehErro(b)) return b;
        if (n.o === '&') return String(a ?? '') + String(b ?? '');
        if (['=', '<>', '<', '>', '<=', '>='].includes(n.o)) {
          const c = comparar(a, b);
          return { '=': c === 0, '<>': c !== 0, '<': c < 0, '>': c > 0, '<=': c <= 0, '>=': c >= 0 }[n.o];
        }
        const x = num(a), y = num(b);
        if (ehErro(x)) return x; if (ehErro(y)) return y;
        if (n.o === '+') return x + y; if (n.o === '-') return x - y; if (n.o === '*') return x * y;
        if (n.o === '/') return y === 0 ? DIV0 : x / y;
        if (n.o === '^') return Math.pow(x, y);
        return VALOR;
      }
      case 'fn': {
        if (n.n === 'IFERROR' || n.n === 'SEERRO') { const v = av(n.args[0]); return ehErro(v) ? av(n.args[1] || { k: 'num', v: 0 }) : v; }
        if (n.n === 'IF' || n.n === 'SE') { const t = av(n.args[0]); if (ehErro(t)) return t; const ok = typeof t === 'boolean' ? t : num(t) !== 0; return ok ? av(n.args[1] || { k: 'bool', v: true }) : (n.args[2] ? av(n.args[2]) : false); }
        if (n.n === 'ISERROR' || n.n === 'ÉERRO') return ehErro(av(n.args[0]));
        if (n.n === 'NOT' || n.n === 'NÃO') { const t = av(n.args[0]); return !(typeof t === 'boolean' ? t : num(t) !== 0); }
        if (n.n === 'SEARCH' || n.n === 'LOCALIZAR') { const a = String(av(n.args[0]) ?? '').toLowerCase(), b = String(av(n.args[1]) ?? '').toLowerCase(); const i = b.indexOf(a); return i < 0 ? VALOR : i + 1; }
        const fn = FUNCOES[n.n];
        if (!fn) return NOME;
        // referência a célula conta como faixa (igual ao Excel: vazio e texto são ignorados na SOMA/MÉDIA)
        const args = n.args.map(a => a.k === 'faixa' ? { faixa: true, vals: valsFaixa(a.v) } : (a.k === 'ref' ? { faixa: true, vals: [bruto(a.v)] } : { v: av(a) }));
        return fn(args);
      }
    }
    return VALOR;
  }
  return {
    valor(ref) { return arvores[ref] ? calcular(ref) : bruto(ref); },
    ehFormula(ref) { return !!arvores[ref]; },
    limpar() { for (const k in cache) delete cache[k]; },
  };
}

// ------------------------------------------------------------ formato dos números (igual ao Excel, padrão BR)
const MES_ABREV = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
function dataDeSerial(s) { const ms = Math.round((s - 25569) * 86400000); const d = new Date(ms); return { d: d.getUTCDate(), m: d.getUTCMonth(), a: d.getUTCFullYear() }; }
function milhar(n, casas) {
  const s = Math.abs(n).toFixed(casas).split('.');
  s[0] = s[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return (n < 0 && Number(n.toFixed(casas)) !== 0 ? '-' : '') + s.join(',');
}
function semMilhar(n, casas) { const t = n.toFixed(casas).replace('.', ','); return t === '-0' || /^-0,0*$/.test(t) ? t.slice(1) : t; }
function geral(n) {
  if (Number.isInteger(n)) return String(n);
  const a = Math.abs(n);
  let t = a >= 1e11 || (a < 1e-9 && a > 0) ? n.toExponential(5) : String(parseFloat(n.toPrecision(10)));
  return t.replace('.', ',');
}
export function formatar(v, nf) {
  if (v === null || v === undefined) return '';
  if (ehErro(v)) return v.t;
  if (typeof v === 'boolean') return v ? 'VERDADEIRO' : 'FALSO';
  let ehData = false;
  if (typeof v === 'object' && 'd' in v) { v = v.d; ehData = true; }
  if (typeof v !== 'number') return String(v);
  if (!nf || nf === 'General' || nf === '@') {
    if (ehData) { const d = dataDeSerial(v); return `${String(d.d).padStart(2, '0')}/${String(d.m + 1).padStart(2, '0')}/${d.a}`; }
    return geral(v);
  }
  const sec = nf.split(';');
  let f = sec[0];
  if (v < 0 && sec[1] !== undefined) { f = sec[1]; v = -v; }
  else if (v === 0 && sec[2] !== undefined && /"-"/.test(sec[2])) { return (/R\$/.test(nf) ? 'R$ ' : '') + '-'; }
  const limpo = f.replace(/\[\$-[0-9A-F]+\]/gi, '').replace(/\[[^\]]*\]/g, '').replace(/_./g, '').replace(/\\(.)/g, '$1').replace(/\*./g, '').replace(/;@$/, '');
  if (/[dmy]/i.test(limpo) && !/0/.test(limpo)) {
    const d = dataDeSerial(v), y4 = String(d.a), y2 = y4.slice(2);
    let s = limpo.replace(/"/g, '');
    if (/^m+-d+-y+$/i.test(s)) return `${String(d.d).padStart(2, '0')}/${String(d.m + 1).padStart(2, '0')}/${y4}`; // formato curto do sistema
    const MES_LONGO = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
    return s.replace(/yyyy|yy|mmmm|mmm|mm|m|dd|d/gi, t => ({ yyyy: y4, yy: y2, mmmm: MES_LONGO[d.m], mmm: MES_ABREV[d.m], mm: String(d.m + 1).padStart(2, '0'), m: String(d.m + 1), dd: String(d.d).padStart(2, '0'), d: String(d.d) })[t.toLowerCase()]);
  }
  const pct = limpo.includes('%');
  const n = pct ? v * 100 : v;
  const dec = /0\.(0+)/.exec(limpo); const casas = dec ? dec[1].length : 0;
  const temMilhar = /#,##0|0,0/.test(limpo);
  let corpo = temMilhar ? milhar(n, casas) : semMilhar(n, casas);
  const zeros = /^0{2,}$/.exec(limpo.replace(/[^0]/g, '') === limpo ? limpo : '');
  if (zeros && !temMilhar && !casas) corpo = String(Math.round(n)).padStart(zeros[0].length, '0');
  const rs = /R\$/.test(limpo) ? 'R$ ' : '';
  return (sec[1] !== undefined && sec[0] !== f && /-/.test(sec[1]) ? '-' : '') + rs + corpo + (pct ? '%' : '');
}

// ------------------------------------------------------------ entrada digitada -> valor
function interpretar(txt, nf) {
  const s = String(txt ?? '').trim();
  if (s === '') return null;
  const ehPct = nf && nf.includes('%');
  const ehDataNf = nf && /[dmy]/i.test(nf.replace(/\[[^\]]*\]/g, '').replace(/"[^"]*"/g, '')) && !/0/.test(nf);
  let m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/.exec(s);
  if (m) {
    let a = m[3] ? parseInt(m[3], 10) : new Date().getFullYear(); if (a < 100) a += 2000;
    const ms = Date.UTC(a, parseInt(m[2], 10) - 1, parseInt(m[1], 10));
    return { d: ms / 86400000 + 25569 };
  }
  m = /^(-?)(R\$\s*)?([\d.]*\d(?:,\d+)?|\d*,\d+)\s*(%?)$/i.exec(s.replace(/\s/g, ' '));
  if (m) {
    let corpo = m[3];
    if (corpo.includes(',')) corpo = corpo.replace(/\./g, '').replace(',', '.');
    else if (/^\d{1,3}(\.\d{3})+$/.test(corpo)) corpo = corpo.replace(/\./g, '');
    let n = parseFloat(corpo); if (m[1]) n = -n;
    if (m[4] === '%' || ehPct) n = n / 100;
    return n;
  }
  if (/^-?\d+\.\d+$/.test(s)) { let n = parseFloat(s); if (ehPct) n /= 100; return n; }
  if (ehDataNf && /^\d+$/.test(s)) return parseInt(s, 10);
  return s;
}
function paraEdicao(v, nf) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object' && 'd' in v) { const d = dataDeSerial(v.d); return `${String(d.d).padStart(2, '0')}/${String(d.m + 1).padStart(2, '0')}/${d.a}`; }
  if (typeof v === 'number') {
    if (nf && nf.includes('%')) return String(parseFloat((v * 100).toPrecision(12))).replace('.', ',') + '%';
    return String(parseFloat(v.toPrecision(12))).replace('.', ',');
  }
  return String(v);
}

// ------------------------------------------------------------ regras de cor
function prepararCF(aba) {
  return (aba.cf || []).map(r => {
    const faixas = String(r.faixa).split(/\s+/).filter(Boolean).map(faixa);
    const lim = (r.f || []).map(x => { const n = Number(x); return isNaN(n) ? x : n; });
    let texto = r.texto;
    if (!texto && r.tipo === 'containsText' && r.f && r.f[0]) { const m = /SEARCH\("([^"]*)"/i.exec(r.f[0]); if (m) texto = m[1]; }
    return { ...r, faixas, lim, texto };
  });
}
function testaRegra(r, v, motor) {
  if (r.tipo === 'containsText') return v !== null && v !== undefined && String(ehErro(v) ? v.t : (typeof v === 'object' && 'd' in v ? v.d : v)).toLowerCase().includes(String(r.texto || '').toLowerCase());
  if (r.tipo !== 'cellIs') return false;
  if (v === null || v === undefined || v === '' || ehErro(v)) return false;
  let x = typeof v === 'object' && 'd' in v ? v.d : v;
  const lim = r.lim.map(l => typeof l === 'number' ? l : (lerRef(l) ? motor.valor(String(l).replace(/\$/g, '')) : String(l).replace(/^"|"$/g, '')));
  if (typeof x !== 'number' && typeof lim[0] === 'number') return false; // texto nunca entra em regra numérica (igual ao Excel)
  const c = i => comparar(x, lim[i]);
  switch (r.op) {
    case 'between': return c(0) >= 0 && c(1) <= 0 || (comparar(x, lim[1]) >= 0 && comparar(x, lim[0]) <= 0);
    case 'notBetween': return !(c(0) >= 0 && c(1) <= 0);
    case 'equal': return c(0) === 0;
    case 'notEqual': return c(0) !== 0;
    case 'greaterThan': return c(0) > 0;
    case 'lessThan': return c(0) < 0;
    case 'greaterThanOrEqual': return c(0) >= 0;
    case 'lessThanOrEqual': return c(0) <= 0;
  }
  return false;
}

// ------------------------------------------------------------ desenho
const BORDA = { thin: '1px solid', medium: '2px solid', thick: '3px solid', dashed: '1px dashed', dotted: '1px dotted', double: '3px double', hair: '1px solid', mediumDashed: '2px dashed' };
function cssBorda(b) { return b ? `${BORDA[b[0]] || '1px solid'} ${b[1] || '#000'}` : ''; }
function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

let estiloInjetado = false;
function injetarEstilo() {
  if (estiloInjetado) return; estiloInjetado = true;
  const st = document.createElement('style');
  st.textContent = `
  .xl-wrap{position:relative;overflow:auto;max-width:100%;max-height:calc(100vh - 170px);border:1px solid #d0d7de;background:#fff;}
  .xl-tab{border-collapse:collapse;table-layout:fixed;font-family:Calibri,'Segoe UI',Arial,sans-serif;font-size:11pt;color:#000;background:#fff;}
  .xl-tab td{padding:0 3px;overflow:hidden;white-space:nowrap;vertical-align:bottom;line-height:1.15;box-sizing:border-box;}
  .xl-tab td.xl-wr{white-space:pre-wrap;word-break:break-word;}
  .xl-tab td.xl-ed{cursor:cell;}
  .xl-tab td.xl-ed:hover{outline:1px solid #2b7cd3;outline-offset:-1px;}
  .xl-tab td.xl-sel{outline:2px solid #217346 !important;outline-offset:-2px;}
  .xl-tab td.xl-fx{cursor:default;}
  .xl-tab td input.xl-inp,.xl-tab td textarea.xl-inp{width:100%;height:100%;min-height:18px;border:none;outline:2px solid #217346;font:inherit;padding:0 2px;margin:0;background:#fff;box-sizing:border-box;resize:none;}
  .xl-regua td{background:#f3f3f3;color:#666;font-size:10px;text-align:center;border:1px solid #d4d4d4;height:16px;position:relative;user-select:none;padding:0;}
  .xl-regua td .xl-alca{position:absolute;right:-3px;top:0;width:7px;height:100%;cursor:col-resize;z-index:3;}
  .xl-regua td .xl-alca:hover{background:#217346;opacity:.5;}
  .xl-logo{position:absolute;pointer-events:none;z-index:2;}
  .xl-fix{position:sticky;z-index:1;}
  .xl-graf{position:absolute;z-index:2;background:#fff;border:1px solid #d9d9d9;padding:4px;box-sizing:border-box;}
  `;
  document.head.appendChild(st);
}

export function criarPlanilha(alvo, aba, op = {}) {
  injetarEstilo();
  const valoresRef = { v: { ...(op.valores || {}) } };
  const motor = criarMotor(aba, valoresRef);
  const regras = prepararCF(aba);
  let larguras = { ...aba.larguras, ...(op.larguras || {}) };
  const nLin = aba.linhas, nCol = aba.colunas;

  // mescladas: topo-esquerdo -> tamanho; demais -> cobertas
  const mesc = {}, coberta = new Set();
  for (const m of aba.mescladas) {
    const f = faixa(m);
    mesc[colLetra(f.c1) + f.r1] = f;
    for (let r = f.r1; r <= f.r2; r++) for (let c = f.c1; c <= f.c2; c++) if (r !== f.r1 || c !== f.c1) coberta.add(colLetra(c) + r);
  }
  const est = ref => { const c = aba.celulas[ref]; return (c && c.s) ? aba.estilos[c.s] : {}; };
  const congelaCols = aba.congelar ? (lerRef(aba.congelar).c - 1) : 0;

  let selecionada = null;

  function corRegras(ref, v) {
    const p = lerRef(ref); let bg = null, fc = null;
    for (const r of regras) {
      if (!r.faixas.some(f => dentro(f, p.c, p.r))) continue;
      if (testaRegra(r, v, motor)) { if (!bg && r.bg) bg = r.bg; if (!fc && r.fc) fc = r.fc; if (r.para) break; }
    }
    return { bg, fc };
  }

  function estiloTd(ref, e, f) {
    const s = [];
    if (e.bg) s.push(`background:${e.bg}`);
    if (e.fc) s.push(`color:${e.fc}`);
    if (e.b) s.push('font-weight:bold');
    if (e.i) s.push('font-style:italic');
    if (e.u) s.push('text-decoration:underline');
    if (e.sz) s.push(`font-size:${e.sz}pt`);
    const ha = e.ha || null;
    if (ha === 'center' || ha === 'centerContinuous') s.push('text-align:center');
    else if (ha === 'right') s.push('text-align:right');
    else if (ha === 'left') s.push('text-align:left');
    else if (ha === 'justify') s.push('text-align:justify');
    s.push(`vertical-align:${e.va === 'center' ? 'middle' : (e.va === 'top' ? 'top' : 'bottom')}`);
    if (e.rot === 90 || (e.rot > 0 && e.rot <= 90)) s.push('writing-mode:vertical-rl;transform:rotate(180deg)');
    else if (e.rot === 180 || (e.rot > 90 && e.rot < 180)) s.push('writing-mode:vertical-rl');
    else if (e.rot === 255) s.push('writing-mode:vertical-rl;text-orientation:upright');
    // bordas: do topo-esquerdo; direita/baixo vêm da última coluna/linha da mesclada
    let bl = e.bl, bt = e.bt, br = e.br, bb = e.bb;
    if (f) {
      const eR = est(colLetra(f.c2) + f.r1), eB = est(colLetra(f.c1) + f.r2);
      br = eR.br || br; bb = eB.bb || bb;
    }
    if (bl) s.push(`border-left:${cssBorda(bl)}`); if (br) s.push(`border-right:${cssBorda(br)}`);
    if (bt) s.push(`border-top:${cssBorda(bt)}`); if (bb) s.push(`border-bottom:${cssBorda(bb)}`);
    return s;
  }

  function htmlCelula(ref) {
    const e = est(ref);
    const v = motor.valor(ref);
    const ehNum = typeof v === 'number' || (v && typeof v === 'object' && 'd' in v);
    const cf = corRegras(ref, v);
    const e2 = { ...e }; if (cf.bg) e2.bg = cf.bg; if (cf.fc) e2.fc = cf.fc;
    if (!e2.ha && ehNum) e2.ha = 'right';
    if (!e2.ha && (ehErro(v) || typeof v === 'boolean')) e2.ha = 'center';
    return { texto: formatar(v, e.nf), estilo: e2 };
  }

  function desenhar() {
    motor.limpar();
    const larg = c => Math.max(0, larguras[colLetra(c)] ?? 64);
    // posição das colunas congeladas
    const esq = []; let acc = 0; for (let c = 1; c <= nCol; c++) { esq[c] = acc; acc += larg(c); }
    let h = `<table class="xl-tab" style="width:${acc}px"><colgroup>`;
    for (let c = 1; c <= nCol; c++) h += `<col style="width:${larg(c)}px">`;
    h += '</colgroup>';
    if (op.podeAjustarColunas) {
      h += '<tr class="xl-regua">';
      for (let c = 1; c <= nCol; c++) h += `<td data-col="${colLetra(c)}" title="Arraste a borda para ajustar a largura${aba.familias && aba.familias[colLetra(c)] ? ' (vale para todas as colunas iguais dos outros meses)' : ''}">${colLetra(c)}<span class="xl-alca" data-col="${colLetra(c)}"></span></td>`;
      h += '</tr>';
    }
    for (let r = 1; r <= nLin; r++) {
      const alt = aba.alturas[r] ?? 20;
      h += `<tr style="height:${alt}px">`;
      for (let c = 1; c <= nCol; c++) {
        const ref = colLetra(c) + r;
        if (coberta.has(ref)) continue;
        const f = mesc[ref];
        const { texto, estilo } = htmlCelula(ref);
        const sty = estiloTd(ref, estilo, f);
        if (c <= congelaCols) { sty.push(`left:${esq[c]}px`); if (!estilo.bg) sty.push('background:#fff'); }
        const cls = [];
        if (estilo.wr || texto.includes('\n')) cls.push('xl-wr');
        if (c <= congelaCols) cls.push('xl-fix');
        const ehF = motor.ehFormula(ref);
        if (op.podeEditar) cls.push(ehF ? 'xl-fx' : 'xl-ed');
        const span = f ? ` colspan="${f.c2 - f.c1 + 1}" rowspan="${f.r2 - f.r1 + 1}"` : '';
        const tit = ehF && op.podeEditar ? ` title="Fórmula: =${esc(aba.celulas[ref].f)}"` : '';
        h += `<td data-ref="${ref}" class="${cls.join(' ')}"${span}${tit} style="${sty.join(';')}">${esc(texto)}</td>`;
      }
      h += '</tr>';
    }
    h += '</table>';
    const topoRegua = op.podeAjustarColunas ? 17 : 0;
    const xy = A => { const cc = colNum(A.col); let x = 0; for (let c = 1; c < cc; c++) x += larg(c); let y = topoRegua; for (let r = 1; r < A.lin; r++) y += aba.alturas[r] ?? 20; return { x: x + (A.dx || 0), y: y + (A.dy || 0) }; };
    // gráficos (mesmo lugar do Excel)
    (aba.graficos || []).forEach((g, i) => {
      const p1 = xy(g.de), p2 = g.ate ? xy(g.ate) : { x: p1.x + 480, y: p1.y + 290 };
      h += `<div class="xl-graf" data-g="${i}" style="left:${p1.x}px;top:${p1.y}px;width:${Math.max(120, p2.x - p1.x)}px;height:${Math.max(90, p2.y - p1.y)}px"><canvas></canvas></div>`;
    });
    // logo
    if (aba.logo) {
      const L = aba.logo; const { x, y } = xy(L);
      let w = L.w, hh = L.h;
      if (L.ate) { const p2 = xy(L.ate); w = Math.max(10, p2.x - x); hh = Math.max(10, p2.y - y); }
      h += `<img class="xl-logo" src="${op.logoUrl || '../assets/rg06_logo.png'}" style="left:${x}px;top:${y}px;width:${w}px;height:${hh}px" alt="">`;
    }
    const scroll = alvo.querySelector('.xl-wrap');
    const sx = scroll ? scroll.scrollLeft : 0, sy = scroll ? scroll.scrollTop : 0;
    alvo.innerHTML = `<div class="xl-wrap">${h}</div>`;
    const wrap = alvo.querySelector('.xl-wrap');
    wrap.scrollLeft = sx; wrap.scrollTop = sy;
    ligar(wrap);
    desenharGraficos(wrap);
  }

  // -------------------------------------------------------- gráficos com Chart.js
  function valoresFaixa(txt) {
    const f = faixa(txt), out = [];
    for (let r = f.r1; r <= f.r2; r++) for (let c = f.c1; c <= f.c2; c++) out.push(motor.valor(colLetra(c) + r));
    return out;
  }
  function carregarChart() {
    if (window.Chart) return Promise.resolve(window.Chart);
    if (!window.__rg06ChartP) window.__rg06ChartP = new Promise((ok, erro) => { const sc = document.createElement('script'); sc.src = 'https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js'; sc.onload = () => ok(window.Chart); sc.onerror = erro; document.head.appendChild(sc); });
    return window.__rg06ChartP;
  }
  function desenharGraficos(wrap) {
    const caixas = wrap.querySelectorAll('.xl-graf'); if (!caixas.length) return;
    carregarChart().then(Chart => {
      caixas.forEach(div => {
        const g = aba.graficos[+div.dataset.g];
        const nPts = Math.max(...g.series.map(sr => sr.valRef ? valoresFaixa(sr.valRef).length : 0), 0);
        const s0 = g.series.find(sr => sr.catRef) || g.series[0];
        let cats = s0 && s0.catRef ? valoresFaixa(s0.catRef).map(v => formatar(v, null)) : (s0 && s0.cat) || [];
        if (!cats.length) cats = Array.from({ length: nPts }, (_, i) => String(i + 1));
        const nf = sr => { const p = lerRef(sr.valRef.split(':')[0]); const e = p ? est(colLetra(p.c) + p.r) : {}; return e.nf; };
        const datasets = g.series.map((sr, i) => {
          const vals = sr.valRef ? valoresFaixa(sr.valRef).map(v => (typeof v === 'number' ? v : (v && typeof v === 'object' && 'd' in v ? v.d : null))) : [];
          const nome = sr.nomeRef ? formatar(motor.valor(sr.nomeRef), null) : (sr.nome || `Série ${i + 1}`);
          const cor = sr.cor || ['#4472C4', '#ED7D31', '#A5A5A5', '#FFC000', '#5B9BD5', '#70AD47'][i % 6];
          return { type: sr.tipo === 'line' ? 'line' : 'bar', label: nome, data: vals, backgroundColor: cor, borderColor: cor, borderWidth: sr.tipo === 'line' ? 2 : 0, _nf: nf(sr) };
        });
        const cv = div.querySelector('canvas');
        if (cv._chart) cv._chart.destroy();
        cv._chart = new Chart(cv, {
          type: 'bar', data: { labels: cats, datasets },
          options: {
            responsive: true, maintainAspectRatio: false, animation: false,
            indexAxis: g.series.some(sr => sr.horizontal) ? 'y' : 'x',
            plugins: { title: { display: !!g.titulo, text: g.titulo, font: { size: 14, weight: 'bold' }, color: '#000' },
              legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } },
              tooltip: { callbacks: { label: c => `${c.dataset.label}: ${formatar(c.raw, c.dataset._nf)}` } } },
            scales: { y: { beginAtZero: true, ticks: { callback: v => formatar(v, datasets[0] && datasets[0]._nf && datasets[0]._nf.includes('%') ? '0%' : null), font: { size: 10 } } }, x: { ticks: { font: { size: 10 } } } },
          },
        });
      });
    }).catch(() => caixas.forEach(d => { d.innerHTML = '<div style="padding:8px;color:#888;font-size:11px">Gráfico indisponível (sem internet para carregar o Chart.js)</div>'; }));
  }

  // -------------------------------------------------------- edição
  function editar(td) {
    const ref = td.dataset.ref;
    if (motor.ehFormula(ref)) return;
    const e = est(ref);
    const atual = paraEdicao(valoresRef.v[ref] ?? null, e.nf);
    const multi = (e.wr || String(atual).includes('\n'));
    const inp = document.createElement(multi ? 'textarea' : 'input');
    inp.className = 'xl-inp'; inp.value = atual;
    const altura = td.offsetHeight;
    td.textContent = ''; td.appendChild(inp);
    if (multi) inp.style.height = Math.max(altura, 40) + 'px';
    inp.focus(); inp.select();
    let feito = false;
    const fim = (salvar, mover) => {
      if (feito) return; feito = true;
      if (salvar) {
        const novo = interpretar(inp.value, e.nf);
        const antigo = valoresRef.v[ref] ?? null;
        if (JSON.stringify(novo) !== JSON.stringify(antigo)) {
          if (novo === null) delete valoresRef.v[ref]; else valoresRef.v[ref] = novo;
          op.aoMudarValor && op.aoMudarValor(ref, novo);
        }
      }
      desenhar();
      if (mover) { const p = lerRef(ref); const prox = colLetra(p.c + (mover === 'dir' ? 1 : 0)) + (p.r + (mover === 'baixo' ? 1 : 0)); selecionar(prox); }
    };
    inp.addEventListener('blur', () => fim(true));
    inp.addEventListener('keydown', ev => {
      if (ev.key === 'Enter' && !(multi && ev.altKey) && !(multi && ev.shiftKey)) { ev.preventDefault(); fim(true, 'baixo'); }
      else if (ev.key === 'Enter' && multi && ev.altKey) { ev.preventDefault(); const p = inp.selectionStart; inp.value = inp.value.slice(0, p) + '\n' + inp.value.slice(inp.selectionEnd); inp.selectionStart = inp.selectionEnd = p + 1; }
      else if (ev.key === 'Tab') { ev.preventDefault(); fim(true, 'dir'); }
      else if (ev.key === 'Escape') { ev.preventDefault(); fim(false); }
    });
  }
  function selecionar(ref) {
    const wrap = alvo.querySelector('.xl-wrap'); if (!wrap) return;
    wrap.querySelectorAll('td.xl-sel').forEach(t => t.classList.remove('xl-sel'));
    const td = wrap.querySelector(`td[data-ref="${ref}"]`);
    selecionada = td ? ref : null;
    if (td) { td.classList.add('xl-sel'); td.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
  }

  function ligar(wrap) {
    if (op.podeEditar) {
      wrap.addEventListener('click', ev => { const td = ev.target.closest('td[data-ref]'); if (td) selecionar(td.dataset.ref); });
      wrap.addEventListener('dblclick', ev => { const td = ev.target.closest('td.xl-ed'); if (td) editar(td); });
      wrap.tabIndex = 0;
      wrap.addEventListener('keydown', ev => {
        if (!selecionada || ev.target.classList.contains('xl-inp')) return;
        const td = wrap.querySelector(`td[data-ref="${selecionada}"]`); if (!td) return;
        const p = lerRef(selecionada);
        const mov = { ArrowDown: [0, 1], ArrowUp: [0, -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[ev.key];
        if (mov) { ev.preventDefault(); let c = p.c + mov[0], r = p.r + mov[1]; for (let i = 0; i < 30 && coberta.has(colLetra(c) + r); i++) { c += mov[0]; r += mov[1]; } if (c >= 1 && r >= 1 && c <= nCol && r <= nLin) selecionar(colLetra(c) + r); return; }
        if (ev.key === 'Enter' || ev.key === 'F2') { ev.preventDefault(); if (td.classList.contains('xl-ed')) editar(td); return; }
        if ((ev.key === 'Delete' || ev.key === 'Backspace') && td.classList.contains('xl-ed')) {
          ev.preventDefault(); if (valoresRef.v[selecionada] !== undefined) { delete valoresRef.v[selecionada]; op.aoMudarValor && op.aoMudarValor(selecionada, null); const s = selecionada; desenhar(); selecionar(s); } return;
        }
        if (ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey && td.classList.contains('xl-ed')) { editar(td); const inp = td.querySelector('.xl-inp'); if (inp) { inp.value = ''; } }
      });
    }
    if (op.podeAjustarColunas) {
      wrap.querySelectorAll('.xl-alca').forEach(a => a.addEventListener('mousedown', ev => {
        ev.preventDefault(); ev.stopPropagation();
        const col = a.dataset.col, x0 = ev.clientX, w0 = larguras[col] ?? 64;
        const fam = aba.familias && aba.familias[col];
        const alvoCols = fam ? Object.keys(aba.familias).filter(k => aba.familias[k] === fam) : [col];
        const tabela = wrap.querySelector('.xl-tab'); const cols = tabela.querySelectorAll('col');
        const mover = e2 => {
          const w = Math.max(8, Math.round(w0 + e2.clientX - x0));
          for (const k of alvoCols) { larguras[k] = w; const c = colNum(k); if (cols[c - 1]) cols[c - 1].style.width = w + 'px'; }
          let tot = 0; for (let c = 1; c <= nCol; c++) tot += larguras[colLetra(c)] ?? 64; tabela.style.width = tot + 'px';
        };
        const soltar = () => {
          document.removeEventListener('mousemove', mover); document.removeEventListener('mouseup', soltar);
          const mapa = {}; for (const k of alvoCols) mapa[k] = larguras[k];
          op.aoMudarLarguras && op.aoMudarLarguras(mapa);
          desenhar();
        };
        document.addEventListener('mousemove', mover); document.addEventListener('mouseup', soltar);
      }));
    }
  }

  desenhar();
  return {
    atualizarValores(novos) { valoresRef.v = { ...(novos || {}) }; const s = selecionada; desenhar(); if (s) selecionar(s); },
    atualizarLarguras(novas) { larguras = { ...aba.larguras, ...(novas || {}) }; desenhar(); },
    valor: ref => motor.valor(ref),
    valores: () => valoresRef.v,
    definirValores(mapa) { for (const [k, v] of Object.entries(mapa)) { if (v === null || v === '') delete valoresRef.v[k]; else valoresRef.v[k] = v; } desenhar(); },
    redesenhar: desenhar,
  };
}

// ------------------------------------------------------------ análise (pendências) a partir da planilha
// Acha a tabela "ANÁLISE DO INDICADOR" (cabeçalho com MÊS / ANÁLISE / AÇÕES / RESPONSÁVEL / PRAZO / STATUS)
// e devolve as linhas, para o painel de pendências.
export function linhasAnalise(aba, valores) {
  const v = valores || {};
  const txt = ref => { const x = v[ref]; return x === undefined || x === null ? '' : (typeof x === 'object' && 'd' in x ? x : String(x)); };
  let cab = null, cols = {};
  for (let r = 1; r <= aba.linhas && !cab; r++) {
    const achados = {};
    for (let c = 1; c <= aba.colunas; c++) {
      const t = String(txt(colLetra(c) + r)).toUpperCase().trim();
      if (t === 'MÊS' || t === 'MES') achados.mes = colLetra(c);
      else if (t.startsWith('ANÁLISE') && t.length < 12) achados.analise = colLetra(c);
      else if (t.startsWith('AÇÕES') || t.startsWith('ACOES')) achados.acao = colLetra(c);
      else if (t.startsWith('RESPONS')) achados.resp = colLetra(c);
      else if (t.startsWith('PRAZO')) achados.prazo = colLetra(c);
      else if (t.startsWith('STATUS')) achados.status = colLetra(c);
    }
    if (achados.mes && achados.status && achados.acao) { cab = r; cols = achados; }
  }
  if (!cab) return [];
  const out = [];
  for (let r = cab + 1; r <= aba.linhas; r++) {
    const mes = txt(cols.mes + r);
    if (!mes && !txt(cols.acao + r) && !txt(cols.status + r)) { if (out.length) break; else continue; }
    out.push({ linha: r, mes: String(mes), analise: String(txt((cols.analise || cols.mes) + r)), acao: String(txt(cols.acao + r)),
      resp: String(txt((cols.resp || cols.acao) + r)), prazo: v[(cols.prazo || cols.acao) + r] ?? '', status: String(txt(cols.status + r)),
      refs: cols });
  }
  return out;
}
