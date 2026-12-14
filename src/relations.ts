/** A bounded, grounded relation language for elementary route/journey facts.
 * It deliberately has no arbitrary expression, eval, optimization or equation search.
 * Single-unknown propagation is followed by bounded linear elimination. Products
 * with two unknown factors remain outside the linear language and need facts.
 */

export type RelationUnit = 'km' | 'h' | 'km/h' | 'count';
export type Evidence = { quote: string };
export type RelationVariable = {
  id: string;
  unit: RelationUnit;
  known: number | null;
  evidence: Evidence | null;
};
export type RelationConstraint = {
  type: 'sum' | 'difference' | 'product' | 'ratio' | 'equal';
  output: string;
  inputs: string[];
  factor: number | null;
  evidence: Evidence;
};
export type RelationGraph = { variables: RelationVariable[]; constraints: RelationConstraint[] };
/** Internal caller proof, never accepted as a model-output/schema field. The
 * engine grants this only to zero-valued variables used solely as departure
 * timestamps when both travelers share the first departure as time origin. */
export type RelationValidationContext = { simultaneousDepartureVariables?: ReadonlySet<string> };
export type Derivation = {
  variable: string;
  value: number;
  constraint_index: number;
  evidence: Evidence;
  rule: string;
  constraint_indices?: number[];
  supporting_evidence?: Evidence[];
};
export type RelationResult = {
  status: 'resolved' | 'needs_clarification';
  resolved: Record<string, number>;
  unresolved: string[];
  derivations: Derivation[];
  questions: string[];
};

export class RelationError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'RelationError';
    this.code = code;
  }
}

const evidenceSchema = {
  type: 'object', additionalProperties: false, required: ['quote'],
  properties: { quote: { type: 'string', minLength: 1, maxLength: 2000 } },
};

/** Reuse this exact schema in the dedicated model parser. Every property is required. */
export const RELATIONS_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['variables', 'constraints'],
  properties: {
    variables: { type: 'array', minItems: 1, maxItems: 64, items: {
      type: 'object', additionalProperties: false, required: ['id', 'unit', 'known', 'evidence'],
      properties: {
        id: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,47}$' },
        unit: { type: 'string', enum: ['km', 'h', 'km/h', 'count'] },
        known: { anyOf: [{ type: 'number', minimum: 0, maximum: 1e12 }, { type: 'null' }] },
        evidence: { anyOf: [evidenceSchema, { type: 'null' }] },
      },
    } },
    constraints: { type: 'array', maxItems: 128, items: {
      type: 'object', additionalProperties: false,
      required: ['type', 'output', 'inputs', 'factor', 'evidence'],
      properties: {
        type: { type: 'string', enum: ['sum', 'difference', 'product', 'ratio', 'equal'] },
        output: { type: 'string' },
        inputs: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string' } },
        factor: { anyOf: [{ type: 'number', exclusiveMinimum: 0, maximum: 1e6 }, { type: 'null' }] },
        evidence: evidenceSchema,
      },
    } },
  },
};

function fail(code: string, message: string): never { throw new RelationError(code, message); }
function object(value: unknown, keys: string[], where: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('invalid_schema', `${where} 必须是对象。`);
  const item = value as Record<string, unknown>;
  if (Object.keys(item).length !== keys.length || keys.some(k => !Object.prototype.hasOwnProperty.call(item, k))) {
    fail('invalid_schema', `${where} 含有缺失或未允许的字段。`);
  }
  return item;
}
function numeric(value: unknown, where: string, positive = false, max = 1e12): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || (positive && value === 0) || value > max) {
    fail('invalid_number', `${where} 必须是${positive ? '正' : '非负'}有限数且不超过 ${max}。`);
  }
  return value;
}
function close(a: number, b: number): boolean {
  return a === b || Math.abs(a - b) <= 1e-10 * Math.max(Math.abs(a), Math.abs(b), Number.MIN_VALUE);
}
function evidence(value: unknown, source: string, where: string): Evidence {
  const item = object(value, ['quote'], where);
  if (typeof item.quote !== 'string' || !item.quote.trim() || item.quote.length > 2000 || !source.includes(item.quote)) {
    fail('ungrounded_evidence', `${where} 必须逐字引用原题中的连续片段。`);
  }
  return { quote: item.quote };
}

const DIGITS: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const NUM = '(?:\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?|[零〇一二两三四五六七八九十百千万点半]+)';

function numberWord(raw: string): number | null {
  if (/^\d/.test(raw)) return Number(raw);
  if (raw === '半' || raw === '一半') return 0.5;
  if (raw.includes('点')) {
    const parts = raw.split('点');
    if (parts.length !== 2 || !parts[1] || ![...parts[1]].every(x => x in DIGITS)) return null;
    const integer = numberWord(parts[0] || '零');
    return integer === null ? null : Number(`${integer}.${[...parts[1]].map(x => DIGITS[x]).join('')}`);
  }
  if ([...raw].every(x => x in DIGITS)) return Number([...raw].map(x => DIGITS[x]).join(''));
  let total = 0, section = 0, digit = 0;
  for (const char of raw) {
    if (char in DIGITS) { digit = DIGITS[char]; continue; }
    if (char === '万') { total += (section + digit || 1) * 10000; section = 0; digit = 0; continue; }
    const multiplier = ({ 十: 10, 百: 100, 千: 1000 } as Record<string, number>)[char];
    if (!multiplier) return null;
    section += (digit || 1) * multiplier;
    digit = 0;
  }
  return total + section + digit;
}

/** Conservative literal verification, including common unit conversions.
 * It verifies a numerical witness, not the semantic role chosen by the model.
 * Quotes must consequently stay specific to the named quantity.
 */
export function witnessedNumbers(quote: string, unit: RelationUnit): number[] {
  const text = quote.normalize('NFKC').replace(/\s+/g, '');
  const found: number[] = [];
  const scan = (pattern: string, scale: (m: RegExpMatchArray) => number | null) => {
    for (const m of text.matchAll(new RegExp(pattern, 'gi'))) {
      const n = numberWord(m[1]);
      const factor = scale(m);
      if (n !== null && factor !== null) found.push(n * factor);
    }
  };
  const distanceScale = (value: string) => /^(米|m)$/i.test(value) ? 0.001 : 1;
  const timeScale = (value: string) => /^(分钟|分|min)$/i.test(value) ? 1 / 60 : /^(秒钟|秒|s)$/i.test(value) ? 1 / 3600 : 1;
  const dist = '(千米|公里|km|米|m)';
  const time = '(小时|钟头|时|h|分钟|min|分|秒钟|秒|s)';
  const beforeNumber = '[^，。；,;\\d零〇一二两三四五六七八九十百千万点半]{0,16}';
  if (unit === 'km/h') {
    scan(`(${NUM})${dist}(?:/|每)${time}`, m => distanceScale(m[2]) / timeScale(m[3]));
    // In this per-time pattern the number is capture group 2, not 1.
    const per = new RegExp(`每${time}(?:行驶|行走|骑行|移动|步行|可行|能行|行|走|跑|速度为|速度是|为|是|约)*(${NUM})${dist}`, 'gi');
    for (const m of text.matchAll(per)) {
      const value = numberWord(m[2]);
      if (value !== null) found.push(value * distanceScale(m[3]) / timeScale(m[1]));
    }
    // "每小时比乙多走2千米" states a speed difference of 2 km/h.
    const perDifference = new RegExp(`每${time}${beforeNumber}(${NUM})${dist}`, 'gi');
    for (const m of text.matchAll(perDifference)) {
      const value = numberWord(m[2]);
      if (value !== null) found.push(value * distanceScale(m[3]) / timeScale(m[1]));
    }
    scan(`时速(${NUM})${dist}`, m => distanceScale(m[2]));
    if (/(?:停留|休息|等待|停下|停止|静止)/.test(text) && !/(?:不|未|无|没有|无需|不再).{0,2}(?:停留|休息|等待|停下|停止|静止)/.test(text)) found.push(0);
  } else if (unit === 'h') {
    scan(`(${NUM})${time}`, m => timeScale(m[2]));
  } else if (unit === 'km') {
    const re = new RegExp(`(${NUM})${dist}`, 'gi');
    for (const m of text.matchAll(re)) {
      const end = (m.index || 0) + m[0].length;
      const before = text.slice(0, m.index);
      // A speed such as 3km/h or 每小时行驶3千米 is not a distance fact.
      if (new RegExp(`^(?:/|每)${time}`, 'i').test(text.slice(end)) || new RegExp(`(?:每${time}|时速)${beforeNumber}$`, 'i').test(before)) continue;
      const value = numberWord(m[1]);
      if (value !== null) found.push(value * distanceScale(m[2]));
    }
  } else {
    for (const m of text.matchAll(new RegExp(NUM, 'g'))) {
      const value = numberWord(m[0]);
      if (value !== null && Number.isInteger(value)) found.push(value);
    }
  }
  return found.filter(Number.isFinite);
}

function factorWitness(quote: string, factor: number): boolean {
  const text = quote.normalize('NFKC').replace(/\s+/g, '');
  const values: number[] = [];
  for (const m of text.matchAll(new RegExp(`(${NUM})倍`, 'g'))) {
    const value = numberWord(m[1]);
    if (value !== null) values.push(value);
  }
  for (const m of text.matchAll(new RegExp(`(${NUM})分之(${NUM})`, 'g'))) {
    const denominator = numberWord(m[1]), numerator = numberWord(m[2]);
    if (denominator && numerator !== null) values.push(numerator / denominator);
  }
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)/g)) {
    if (Number(m[2]) > 0) values.push(Number(m[1]) / Number(m[2]));
  }
  if (text.includes('一半')) values.push(0.5);
  return values.some(n => close(n, factor));
}

export function hasSimultaneousDeparture(quote: string): boolean {
  const text = quote.normalize('NFKC').replace(/\s+/g, '');
  if (/(?:并非|并不是|不是|没有|未|不)(?:同一时刻|同一时间|同时|一起|一同)/.test(text)) return false;
  return /(?:同时|同一时刻|同一时间|一起|一同)(?:相向|同向|匀速|各自|分别|从两端点?|从两地|由两端点?|由两地|从各自起点|由各自起点){0,4}(?:出发|启程|动身|起步|行驶|步行|行走|骑行|跑步)/.test(text);
}

export function validateRelationGraph(value: unknown, sourceText: string, context?: RelationValidationContext): RelationGraph {
  if (typeof sourceText !== 'string' || !sourceText.trim() || sourceText.length > 20000) fail('invalid_source', '请提供完整原题以核对关系依据。');
  const raw = object(value, ['variables', 'constraints'], '关系图');
  if (!Array.isArray(raw.variables) || raw.variables.length < 1 || raw.variables.length > 64 || !Array.isArray(raw.constraints) || raw.constraints.length > 128) fail('invalid_schema', '关系图最多支持 64 个变量与 128 条关系。');
  const byId = new Map<string, RelationVariable>();
  const variables = raw.variables.map((item, index) => {
    const row = object(item, ['id', 'unit', 'known', 'evidence'], `变量 ${index + 1}`);
    if (typeof row.id !== 'string' || !/^[a-z][a-z0-9_]{0,47}$/.test(row.id) || byId.has(row.id)) fail('invalid_schema', '变量标识必须有效且唯一。');
    if (!['km', 'h', 'km/h', 'count'].includes(row.unit as string)) fail('invalid_unit', `变量 ${row.id} 的单位不受支持。`);
    const unit = row.unit as RelationUnit;
    const known = row.known === null ? null : numeric(row.known, `变量 ${row.id}`);
    let proof: Evidence | null = null;
    if (known !== null) {
      proof = evidence(row.evidence, sourceText, `变量 ${row.id} 的依据`);
      const normalizedOrigin = unit === 'h' && known === 0 && context?.simultaneousDepartureVariables?.has(row.id) && hasSimultaneousDeparture(proof.quote);
      if (!normalizedOrigin && !witnessedNumbers(proof.quote, unit).some(n => close(n, known))) fail('ungrounded_number', `无法从原文依据核实变量 ${row.id} 的数值与单位，请补充明确条件。`);
      if (unit === 'count' && !Number.isInteger(known)) fail('invalid_number', '格点数量必须是整数。');
    } else if (row.evidence !== null) fail('invalid_schema', '未知变量的原文数值依据必须为 null。');
    const variable: RelationVariable = { id: row.id, unit, known, evidence: proof };
    byId.set(variable.id, variable);
    return variable;
  });
  const constraints = raw.constraints.map((item, index) => {
    const row = object(item, ['type', 'output', 'inputs', 'factor', 'evidence'], `关系 ${index + 1}`);
    if (!['sum', 'difference', 'product', 'ratio', 'equal'].includes(row.type as string)) fail('invalid_schema', '关系运算不受支持。');
    if (typeof row.output !== 'string' || !byId.has(row.output) || !Array.isArray(row.inputs) || !row.inputs.every(x => typeof x === 'string' && byId.has(x))) fail('unknown_variable', '关系引用了未定义变量。');
    const type = row.type as RelationConstraint['type'];
    const inputs = row.inputs as string[];
    const expected = type === 'sum' ? inputs.length >= 2 && inputs.length <= 8 : inputs.length === (type === 'difference' || type === 'product' ? 2 : 1);
    if (!expected || new Set([row.output, ...inputs]).size !== inputs.length + 1) fail('invalid_schema', '关系的输入数量不正确，或包含重复/自引用变量。');
    const proof = evidence(row.evidence, sourceText, `关系 ${index + 1} 的依据`);
    let factor: number | null = null;
    if (type === 'ratio') {
      factor = numeric(row.factor, '倍数', true, 1e6);
      if (!factorWitness(proof.quote, factor)) fail('ungrounded_number', '原文依据中没有可核实的倍数，请补充倍率条件。');
    } else if (row.factor !== null) fail('invalid_schema', '仅 ratio 关系可以指定 factor。');
    const outUnit = byId.get(row.output)!.unit;
    const inputUnits = inputs.map(id => byId.get(id)!.unit);
    if (type === 'product') {
      if (outUnit !== 'km' || !((inputUnits[0] === 'km/h' && inputUnits[1] === 'h') || (inputUnits[0] === 'h' && inputUnits[1] === 'km/h'))) fail('invalid_unit', '乘法只支持速度 × 时间 = 路程，不能混用单位。');
    } else if (!inputUnits.every(unit => unit === outUnit)) fail('invalid_unit', '和、差、倍数和相等关系中的变量必须具有同一单位。');
    return { type, output: row.output, inputs: [...inputs], factor, evidence: proof };
  });
  return { variables, constraints };
}

function evaluate(c: RelationConstraint, values: Map<string, number>): number {
  const input = c.inputs.map(id => values.get(id)!);
  if (c.type === 'sum') return input.reduce((a, b) => a + b, 0);
  if (c.type === 'difference') return input[0] - input[1];
  if (c.type === 'product') return input[0] * input[1];
  if (c.type === 'ratio') return input[0] * c.factor!;
  return input[0];
}

function infer(c: RelationConstraint, target: string, values: Map<string, number>): number | null {
  if (target === c.output) return evaluate(c, values);
  const out = values.get(c.output)!;
  const index = c.inputs.indexOf(target);
  if (c.type === 'sum') return out - c.inputs.reduce((sum, id) => id === target ? sum : sum + values.get(id)!, 0);
  if (c.type === 'difference') return index === 0 ? out + values.get(c.inputs[1])! : values.get(c.inputs[0])! - out;
  if (c.type === 'product') {
    const other = values.get(c.inputs[1 - index])!;
    if (other === 0) {
      if (out !== 0) fail('contradiction', '路程不为零但速度或时间为零，条件存在矛盾。');
      return null; // 0 × unknown = 0 does not determine the unknown.
    }
    return out / other;
  }
  return c.type === 'ratio' ? out / c.factor! : out;
}

// Exact decimal rational row arithmetic prevents a tiny nonzero pivot from being
// mistaken for zero. The budget bounds untrusted graph complexity in a Worker.
type Rational = { n: bigint; d: bigint };
const ZERO: Rational = { n: 0n, d: 1n };
const ONE: Rational = { n: 1n, d: 1n };
function gcd(a: bigint, b: bigint): bigint {
  a = a < 0n ? -a : a; b = b < 0n ? -b : b;
  while (b) { const rest = a % b; a = b; b = rest; }
  return a;
}
function rational(n: bigint, d = 1n): Rational {
  if (d === 0n) fail('invalid_solution', '关系计算出现零分母，请补充条件。');
  if (n === 0n) return ZERO;
  if (d < 0n) { n = -n; d = -d; }
  const divisor = gcd(n, d); n /= divisor; d /= divisor;
  if (n.toString(2).length > 8192 || d.toString(2).length > 8192) fail('complexity_limit', '关系运算超出有限精度预算，请使用较小数值或简化条件。');
  return { n, d };
}
function q(value: number): Rational {
  if (!Number.isFinite(value)) fail('invalid_solution', '关系包含非有限数值。');
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(String(value))!;
  const decimals = match[3] || '';
  const exponent = Number(match[4] || 0) - decimals.length;
  const numerator = BigInt((match[1] || '') + match[2] + decimals);
  return exponent >= 0 ? rational(numerator * 10n ** BigInt(exponent)) : rational(numerator, 10n ** BigInt(-exponent));
}
function plus(a: Rational, b: Rational): Rational { return rational(a.n * b.d + b.n * a.d, a.d * b.d); }
function minus(a: Rational, b: Rational): Rational { return rational(a.n * b.d - b.n * a.d, a.d * b.d); }
function times(a: Rational, b: Rational): Rational { return rational(a.n * b.n, a.d * b.d); }
function divide(a: Rational, b: Rational): Rational { return rational(a.n * b.d, a.d * b.n); }
function absolute(a: Rational): Rational { return a.n < 0n ? { n: -a.n, d: a.d } : a; }
function asNumber(a: Rational): number {
  // Leading significant digits avoid Infinity/Infinity for otherwise small ratios.
  const sign = a.n < 0n ? -1 : 1;
  const numerator = (a.n < 0n ? -a.n : a.n).toString(), denominator = a.d.toString();
  const takeN = numerator.slice(0, 16), takeD = denominator.slice(0, 16);
  return sign * (Number(takeN) / Number(takeD)) * 10 ** ((numerator.length - takeN.length) - (denominator.length - takeD.length));
}
function significantResidual(rhs: Rational, scale: Rational): boolean {
  const left = absolute(rhs);
  if (left.n === 0n) return false;
  if (scale.n === 0n) return true;
  // Existing single-step arithmetic uses doubles; allow only relative numerical
  // residue here, not an absolute epsilon that would erase very small facts.
  return left.n * scale.d * 10000000000n > scale.n * left.d;
}

type LinearRow = { coefficients: Rational[]; rhs: Rational; scale: Rational; sources: Set<number> };
function linearStep(graph: RelationGraph, values: Map<string, number>): { id: string; value: number; sources: number[] }[] {
  const variables = graph.variables.filter(variable => !values.has(variable.id));
  if (!variables.length) return [];
  const columns = new Map(variables.map((v, i) => [v.id, i]));
  const rows: LinearRow[] = [];
  graph.constraints.forEach((constraint, index) => {
    const terms = new Map<string, Rational>([[constraint.output, ONE]]);
    let constant = ZERO;
    if (constraint.type === 'sum') for (const id of constraint.inputs) terms.set(id, q(-1));
    if (constraint.type === 'difference') { terms.set(constraint.inputs[0], q(-1)); terms.set(constraint.inputs[1], ONE); }
    if (constraint.type === 'equal') terms.set(constraint.inputs[0], q(-1));
    if (constraint.type === 'ratio') terms.set(constraint.inputs[0], q(-constraint.factor!));
    if (constraint.type === 'product') {
      const [a, b] = constraint.inputs;
      if (values.has(a)) terms.set(b, q(-values.get(a)!));
      else if (values.has(b)) terms.set(a, q(-values.get(b)!));
      else return; // A genuinely nonlinear product is never linearized by guessing.
    }
    const coefficients = variables.map(() => ZERO);
    let scale = ZERO;
    for (const [id, coefficient] of terms) {
      if (values.has(id)) {
        const known = times(coefficient, q(values.get(id)!));
        constant = minus(constant, known);
        scale = plus(scale, absolute(known));
      } else coefficients[columns.get(id)!] = coefficient;
    }
    rows.push({ coefficients, rhs: constant, scale, sources: new Set([index]) });
  });
  let pivotRow = 0;
  const pivots: { row: number; column: number }[] = [];
  for (let column = 0; column < variables.length && pivotRow < rows.length; column++) {
    const found = rows.findIndex((row, i) => i >= pivotRow && row.coefficients[column].n !== 0n);
    if (found < 0) continue;
    [rows[pivotRow], rows[found]] = [rows[found], rows[pivotRow]];
    const pivot = rows[pivotRow], divisor = pivot.coefficients[column];
    pivot.coefficients = pivot.coefficients.map(value => divide(value, divisor));
    pivot.rhs = divide(pivot.rhs, divisor);
    pivot.scale = divide(pivot.scale, absolute(divisor));
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
      if (rowIndex === pivotRow) continue;
      const row = rows[rowIndex], multiplier = row.coefficients[column];
      if (multiplier.n === 0n) continue;
      row.coefficients = row.coefficients.map((value, i) => minus(value, times(multiplier, pivot.coefficients[i])));
      row.rhs = minus(row.rhs, times(multiplier, pivot.rhs));
      row.scale = plus(row.scale, times(absolute(multiplier), pivot.scale));
      for (const source of pivot.sources) row.sources.add(source);
    }
    pivots.push({ row: pivotRow, column }); pivotRow++;
  }
  for (const row of rows) {
    if (row.coefficients.every(value => value.n === 0n) && significantResidual(row.rhs, row.scale)) {
      fail('contradiction', '联立关系互相矛盾，请核对原题中的总和、差值、倍数与运动时间。');
    }
    const nonzero = row.coefficients.filter(value => value.n !== 0n);
    if (nonzero.length && significantResidual(row.rhs, row.scale) &&
      ((nonzero.every(value => value.n > 0n) && row.rhs.n < 0n) ||
       (nonzero.every(value => value.n < 0n) && row.rhs.n > 0n))) {
      fail('invalid_solution', '联立关系要求非负量之和为负数，请核对路程、速度或时间条件。');
    }
  }
  const pivotColumns = new Set(pivots.map(item => item.column));
  const freeColumns = variables.map((_, i) => i).filter(i => !pivotColumns.has(i));
  const inferred: { id: string; value: number; sources: number[] }[] = [];
  for (const pivot of pivots) {
    const row = rows[pivot.row];
    // A pivot variable is unique precisely when it has no free-variable terms.
    if (freeColumns.some(column => row.coefficients[column].n !== 0n)) continue;
    const value = asNumber(row.rhs);
    if (!Number.isFinite(value) || value < 0 || value > 1e12 || (value === 0 && row.rhs.n !== 0n)) fail('invalid_solution', '联立关系得到负数或超出数值支持范围的结果，请核对条件。');
    const variable = variables[pivot.column];
    if (variable.unit === 'count' && row.rhs.d !== 1n) fail('invalid_solution', '格点或数量关系推导出非整数，请核对条件。');
    inferred.push({ id: variable.id, value, sources: [...row.sources].sort((a, b) => a - b) });
  }
  return inferred;
}

export function solveRelations(graph: RelationGraph, sourceText: string, context?: RelationValidationContext): RelationResult {
  // Revalidate even typed inputs; the caller could have decoded untrusted JSON.
  const checked = validateRelationGraph(graph, sourceText, context);
  const values = new Map<string, number>();
  const units = new Map(checked.variables.map(v => [v.id, v.unit]));
  for (const variable of checked.variables) if (variable.known !== null) values.set(variable.id, variable.known);
  const derivations: Derivation[] = [];
  let changed = true;
  while (changed) {
    changed = false;
    checked.constraints.forEach((constraint, index) => {
      const unknown = [constraint.output, ...constraint.inputs].filter(id => !values.has(id));
      if (unknown.length === 0) {
        const expected = evaluate(constraint, values);
        if (!Number.isFinite(expected) || !close(values.get(constraint.output)!, expected)) fail('contradiction', `关系 ${index + 1} 与已知数值或其他关系矛盾，请核对原题。`);
      } else if (unknown.length === 1) {
        let result = infer(constraint, unknown[0], values);
        if (result === null) return;
        if (result === 0 && (constraint.type === 'product' || constraint.type === 'ratio')) {
          const knownOperands = constraint.inputs.filter(id => values.has(id)).map(id => values.get(id)!);
          const strictlyPositive = unknown[0] === constraint.output
            ? knownOperands.every(x => x > 0)
            : values.get(constraint.output)! > 0 && knownOperands.every(x => x > 0);
          if (strictlyPositive) fail('invalid_solution', '推导结果小于当前数值精度范围，请换用更合适的单位。');
        }
        // Cancel a tiny subtraction residue only relative to the actual operands.
        const scale = Math.max(...[constraint.output, ...constraint.inputs].filter(id => values.has(id)).map(id => Math.abs(values.get(id)!)), 1e-300);
        if (result < 0 && Math.abs(result) <= scale * Number.EPSILON * 8) result = 0;
        if (!Number.isFinite(result) || result < 0 || result > 1e12) fail('invalid_solution', `关系 ${index + 1} 推导出负数或超出支持范围的结果，请核对条件。`);
        if (units.get(unknown[0]) === 'count') {
          const rounded = Math.round(result);
          if (!close(result, rounded)) fail('invalid_solution', '格点或数量关系推导出非整数，请核对条件。');
          result = rounded;
        }
        values.set(unknown[0], result);
        derivations.push({ variable: unknown[0], value: result, constraint_index: index, evidence: constraint.evidence, rule: `${constraint.type}: ${constraint.output} ← ${constraint.inputs.join(', ')}` });
        changed = true;
      }
    });
    // Fixed-point propagation exposes known factors; linear elimination can then
    // resolve simultaneous sums/differences and expose further product factors.
    if (!changed) {
      for (const item of linearStep(checked, values)) {
        values.set(item.id, item.value);
        const proofs = item.sources.map(index => checked.constraints[index].evidence);
        derivations.push({ variable: item.id, value: item.value,
          constraint_index: item.sources[0], constraint_indices: item.sources,
          evidence: proofs[0], supporting_evidence: proofs,
          rule: '有限线性关系组消元（该变量不依赖自由变量）' });
        changed = true;
      }
    }
  }
  const unresolved = checked.variables.filter(v => !values.has(v.id)).map(v => v.id);
  return {
    status: unresolved.length ? 'needs_clarification' : 'resolved',
    resolved: Object.fromEntries(values), unresolved, derivations,
    questions: unresolved.length ? ['这些关系仍含自由变量或无法线性化的未知乘积，尚不能唯一确定全部所需数值；请补充条件或将复杂运动过程分段说明。'] : [],
  };
}

export function resolveRelations(value: unknown, sourceText: string, context?: RelationValidationContext): RelationResult {
  return solveRelations(validateRelationGraph(value, sourceText, context), sourceText, context);
}

export const validateRelations = validateRelationGraph;
