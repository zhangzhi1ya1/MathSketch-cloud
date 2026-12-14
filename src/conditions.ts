/** Explicit "what the drawing needs" contract plus per-condition grounding.
 *
 * The model's job is narrowed to reading one condition at a time and stating
 * which requirement it supplies, its value and its verbatim source. Whether the
 * conditions are sufficient is decided here, deterministically, from the
 * contract and the original text -- never by the model's own judgement.
 */
import { witnessedNumbers, hasSimultaneousDeparture } from './relations.ts';

export type ConditionUnit = 'km' | 'h' | 'km/h' | 'count' | null;
export type ConditionRole = 'given' | 'derived' | 'structural' | 'question';
export type ConditionCard = {
  quote: string;
  slot: string;
  value: number | null;
  unit: ConditionUnit;
  role: ConditionRole;
};
export type Requirement = {
  id: string;
  label: string;
  unit: ConditionUnit;
  /** What to ask when this is the only thing genuinely missing. */
  ask: string;
  /** Structural requirements are verified against the original text, not a number. */
  structural?: boolean;
};
export type Branch = {
  id: string;
  label: string;
  /** A sufficient set: if all of these are grounded, the picture is determined. */
  slots: string[];
};

const R: Record<string, Requirement> = {
  travelers: { id: 'travelers', label: '两个运动对象', unit: null, ask: '题目里是哪两个人（或两辆车）在运动？', structural: true },
  motion_opposite: { id: 'motion_opposite', label: '相向运动', unit: null, ask: '两人是相向而行，还是同向而行？', structural: true },
  motion_same: { id: 'motion_same', label: '同向运动', unit: null, ask: '两人是同向而行，还是相向而行？', structural: true },
  departure_together: { id: 'departure_together', label: '同时出发', unit: null, ask: '两人是否同时出发？', structural: true },
  departure_delay: { id: 'departure_delay', label: '晚出发的时间', unit: 'h', ask: '晚出发的人比另一人晚了多少小时？' },
  distance_km: { id: 'distance_km', label: '两人的初始间距', unit: 'km', ask: '两人出发时相距多少千米？' },
  speed_first: { id: 'speed_first', label: '第一人的速度', unit: 'km/h', ask: '第一人的速度是多少千米/小时？' },
  speed_second: { id: 'speed_second', label: '第二人的速度', unit: 'km/h', ask: '第二人的速度是多少千米/小时？' },
  stage_duration: { id: 'stage_duration', label: '分段运动的时长', unit: 'h', ask: '变速或停留的每个阶段持续多少小时？' },
  common_origin: { id: 'common_origin', label: '共同出发地点', unit: null, ask: '两人是否从同一地点先后出发？请写明该地点。', structural: true },
  shuttle_length_km: { id: 'shuttle_length_km', label: '两端点距离', unit: 'km', ask: '往返的两端相距多少千米？' },
  meeting_index: { id: 'meeting_index', label: '第几次相遇', unit: 'count', ask: '题目要求的是第几次相遇？' },
  immediate_return: { id: 'immediate_return', label: '到端点立即折返', unit: null, ask: '两人到达端点后是否立即折返？', structural: true },
  constant_return: { id: 'constant_return', label: '折返后速度不变', unit: null, ask: '折返后是否仍按原速、全程匀速？', structural: true },
  no_rest: { id: 'no_rest', label: '途中不休息', unit: null, ask: '途中是否有停留或休息？', structural: true },
  first_meeting_from_left: { id: 'first_meeting_from_left', label: '第一次相遇距左端的距离', unit: 'km', ask: '第一次相遇处距一端多少千米？' },
  second_meeting_from_right: { id: 'second_meeting_from_right', label: '第二次迎面相遇距另一端的距离', unit: 'km', ask: '第二次迎面相遇处距另一端多少千米？' },
  both_turned: { id: 'both_turned', label: '第二次迎面前双方均已折返', unit: null, ask: '第二次迎面相遇前，两人是否都已到过对方出发点并折返？', structural: true },
  columns: { id: 'columns', label: '网格列数', unit: 'count', ask: '网格有多少列？' },
  rows: { id: 'rows', label: '网格行数', unit: 'count', ask: '网格有多少行？' },
  grid_start: { id: 'grid_start', label: '起点坐标', unit: 'count', ask: '起点坐标是多少？' },
  grid_end: { id: 'grid_end', label: '终点坐标', unit: 'count', ask: '终点坐标是多少？' },
  blocked: { id: 'blocked', label: '障碍点', unit: 'count', ask: '哪些格子是障碍点？' },
  required: { id: 'required', label: '必经点', unit: 'count', ask: '哪些格子是必经点？' },
  moves: { id: 'moves', label: '每步移动方向', unit: null, ask: '每步允许向右、向上还是两者都可以？', structural: true },
};

/** Sufficient condition sets for every fixed template. Optional slots are not
 * listed: their absence never makes a diagram undetermined. */
export const BRANCHES: Branch[] = [
  { id: 'meeting', label: '相向相遇', slots: ['travelers', 'motion_opposite', 'departure_together', 'distance_km', 'speed_first', 'speed_second'] },
  { id: 'chase', label: '同向追及', slots: ['travelers', 'motion_same', 'departure_together', 'distance_km', 'speed_first', 'speed_second'] },
  { id: 'delayed', label: '先后出发', slots: ['travelers', 'motion_same', 'distance_km', 'speed_first', 'speed_second', 'departure_delay'] },
  { id: 'multistage', label: '多阶段/变速运动', slots: ['travelers', 'motion_opposite', 'distance_km', 'speed_first', 'speed_second', 'stage_duration'] },
  { id: 'same_origin_chase', label: '同起点先后追赶', slots: ['travelers', 'motion_same', 'common_origin', 'speed_first', 'speed_second', 'departure_delay'] },
  { id: 'shuttle', label: '恒速往返第 n 次相遇', slots: ['travelers', 'shuttle_length_km', 'speed_first', 'speed_second', 'meeting_index', 'immediate_return', 'constant_return', 'no_rest', 'departure_together'] },
  { id: 'shuttle_classic', label: '经典两次迎面相遇', slots: ['travelers', 'first_meeting_from_left', 'second_meeting_from_right', 'both_turned', 'departure_together', 'immediate_return', 'no_rest'] },
  { id: 'path', label: '网格路径', slots: ['columns', 'rows', 'grid_start', 'grid_end', 'moves'] },
];
const JOURNEY_SLOTS = new Set(BRANCHES.filter(b => b.id !== 'path').flatMap(b => b.slots));
const PATH_SLOTS = new Set(BRANCHES.find(b => b.id === 'path')!.slots);
/** Only these exact wording aliases are normalised to contract slot ids. No
 * new facts or values are introduced; unusable names are still dropped. */
const SLOT_ALIASES: Record<string, string> = {
  start: 'grid_start', end: 'grid_end', length_km: 'shuttle_length_km',
  first_position: 'first_meeting_from_left', second_position: 'second_meeting_from_right',
  delay: 'departure_delay', distance: 'distance_km', speed_a: 'speed_first', speed_b: 'speed_second',
};
/** A branch may accept an equivalent slot when the same fact is named differently
 * in the question (24千米 = shuttle length as well as an initial separation). */
const SLOT_EQUIVALENTS: Record<string, string[]> = {
  shuttle_length_km: ['distance_km'], grid_start: ['start'], grid_end: ['end'],
};
export const REQUIREMENT_CATALOG: Record<string, Requirement[]> = {
  journey: [...JOURNEY_SLOTS].map(id => R[id]),
  path: [...PATH_SLOTS].map(id => R[id]),
};
export const REQUIREMENT_IDS: Record<string, string[]> = {
  journey: [...JOURNEY_SLOTS], path: [...PATH_SLOTS],
};

/** Flat, one-card-per-condition schema. Deliberately much smaller than the
 * nested problem schema: a bad card is dropped locally, never the whole parse. */
export const CONDITION_CARDS_SCHEMA = {
  type: 'array', maxItems: 40, items: {
    type: 'object', additionalProperties: false,
    required: ['quote', 'slot', 'value', 'unit', 'role'],
    properties: {
      quote: { type: 'string', minLength: 1, maxLength: 600 },
      slot: { type: 'string', minLength: 1, maxLength: 64 },
      value: { anyOf: [{ type: 'number', minimum: 0, maximum: 1e12 }, { type: 'null' }] },
      unit: { anyOf: [{ type: 'string', enum: ['km', 'h', 'km/h', 'count'] }, { type: 'null' }] },
      role: { type: 'string', enum: ['given', 'derived', 'structural', 'question'] },
    },
  },
};

const compact = (text: string) => text.normalize('NFKC').replace(/\s+/g, '');
/** Structural facts are checked by the program against the original text. */
const STRUCTURAL_TESTS: Record<string, (text: string) => boolean> = {
  travelers: text => /两人|二者|两人分别|甲乙|甲、乙|[甲乙](?:和|与|、)[甲乙]|各自/.test(text),
  motion_opposite: text => /相向|相对而行|朝对方|对向|迎面/.test(text),
  motion_same: text => /同向|同一方向|同方向|追赶|追上|追及/.test(text),
  departure_together: text => hasSimultaneousDeparture(text) || /(?:同时|同一时刻|同一时间|一起|一同)[^。；;]{0,12}(?:出发|启程|动身|起步|行驶|步行|行走|骑行)/.test(text),
  common_origin: text => {
    if (/(?:同一|同一个|共同)(?:地点|起点|地方)/.test(text)) return true;
    const places = [...text.matchAll(/(?:从|由)([^，。；;、]{1,10}?)(?=(?:出发|动身|沿|骑车|步行|往|向))/g)].map(m => m[1]);
    return places.length >= 2 && new Set(places).size === 1 && /追赶|追上|追及/.test(text);
  },
  immediate_return: text => /(?:立即|立刻|即刻|随即|马上|当即|便|就|直接)[^。；;！？!?]{0,16}(?:折返|折回|返回|返程|掉头|回头|往回|向回)/.test(text) ||
    /(?:到达|抵达)[^。；;！？!?]{0,20}(?:立即|立刻|马上)?(?:折返|原速折返|返回)/.test(text),
  constant_return: text => /原速|速度不变|匀速|恒速|固定速度|始终保持|各自速度不变|全程各自保持|保持这个速度|各自保持/.test(text),
  no_rest: text => /(?:不|无|没有|并未|未曾|从未|全程无)(?:再)?(?:休息|停留|停车|歇息|停歇|暂停|停留)/.test(text) || /全程没有休息|不停留|途中均不停留/.test(text),
  both_turned: text => /(?:双方|两人|二人均|两人都)(?:均|都)?(?:已|均已|都已)?[^。；;]{0,16}(?:折返|对方的出发点|到过对方)/.test(text),
  moves: text => /(?:向右|向上|右或上|只能向右或向上|每步)/.test(text),
};

export type ConditionLedger = {
  status: 'absent' | 'verified';
  cards: ConditionCard[];
  rejected: { index: number; reason: string }[];
  bySlot: Map<string, ConditionCard[]>;
};

function isSubsequence(short: string, long: string): boolean {
  let i = 0;
  for (const char of long) if (short[i] === char) i++;
  return i === short.length;
}

/** Models often drop a character when copying a quote ("每小时3千米" from
 * "每小时行3千米"). Repair only this deletion case, using the unique original
 * clause that contains the quote as a subsequence and still witnesses the same
 * number/unit. Ellipses, added words and spliced quotes are never repaired. */
export function repairQuote(source: string, quote: string, unit: ConditionUnit = null, value: number | null = null): string | null {
  const normalized = compact(quote);
  if (!normalized || /[.…]/.test(normalized)) return null;
  if (source.includes(quote)) return quote;
  const clauses: string[] = [];
  for (const part of source.split(/[，。；;！？!?、\n]+/)) {
    const clause = part.trim();
    if (clause) clauses.push(clause);
  }
  const candidates = clauses.filter(clause => {
    if (!isSubsequence(normalized, compact(clause))) return false;
    if (value === null || unit === null) return true;
    return witnessedNumbers(clause, unit).some(n => n === value || Math.abs(n - value) <= 1e-10 * Math.max(1, Math.abs(value)));
  });
  return candidates.length === 1 ? candidates[0] : null;
}

/** Verify one condition at a time: verbatim quote, known slot, and a number
 * that can actually be witnessed in that quote with the declared unit. */
export function verifyConditionCards(value: unknown, source: string, kind: string): ConditionLedger {
  const allowed = kind === 'path' ? PATH_SLOTS : JOURNEY_SLOTS;
  const text = compact(source);
  const ledger: ConditionLedger = { status: 'absent', cards: [], rejected: [], bySlot: new Map() };
  if (!Array.isArray(value)) return ledger;
  ledger.status = 'verified';
  value.forEach((item: unknown, index: number) => {
    const reject = (reason: string) => ledger.rejected.push({ index, reason });
    if (!item || typeof item !== 'object' || Array.isArray(item)) return reject('not_an_object');
    const card = item as Record<string, unknown>;
    if (typeof card.quote !== 'string' || !card.quote.trim() || card.quote.length > 600) return reject('quote_invalid');
    if (typeof card.slot !== 'string') return reject('slot_unknown');
    const slot = SLOT_ALIASES[card.slot] || card.slot;
    if (!allowed.has(slot)) return reject('slot_unknown');
    if (!['given', 'derived', 'structural', 'question'].includes(card.role as string)) return reject('role_unknown');
    const role = card.role as ConditionRole;
    const unit = card.unit === null || ['km', 'h', 'km/h', 'count'].includes(card.unit as string) ? card.unit as ConditionUnit : undefined;
    if (unit === undefined) return reject('unit_unknown');
    const raw = card.value;
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
      if (raw !== null) return reject('value_invalid');
    } else if (role !== 'given' || unit === null) return reject('value_not_grounded');
    const ground = repairQuote(source, card.quote, unit, typeof raw === 'number' ? raw : null);
    if (ground === null) return reject('quote_not_verbatim');
    let numberValue: number | null = null;
    if (typeof raw === 'number') {
      if (!witnessedNumbers(ground, unit!).some(n => n === raw || Math.abs(n - raw) <= 1e-10 * Math.max(1, Math.abs(raw)))) return reject('ungrounded_number');
      numberValue = raw;
    }
    // A quoted clause can state a numeric condition without a single scalar
    // value (e.g. "起点(0,0)"). Keep its evidence; the program reads the
    // numbers out of the quote with the slot's unit instead of trusting a card.
    const clean: ConditionCard = { quote: ground, slot,
      value: numberValue, unit, role: role === 'given' && numberValue === null ? 'structural' : role };
    const previous = ledger.bySlot.get(clean.slot) || [];
    // Several distinct values may legitimately share one slot (multi-stage
    // speeds, several known segments); only an exact duplicate is dropped.
    if (clean.role === 'given' && previous.some(p => p.role === 'given' && p.value === clean.value)) return reject('duplicate_value');
    ledger.cards.push(clean);
    previous.push(clean);
    ledger.bySlot.set(clean.slot, previous);
  });
  return ledger;
}

export type Coverage = {
  complete: boolean;
  branch: string | null;
  /** Branch closest to being complete, used to phrase a precise question. */
  nearest: { branch: string; missing: Requirement[] } | null;
  satisfied: Record<string, string[]>;
};

/** Decide whether the question is determined. Structural checks use the
 * original text; numeric checks use grounded cards (given or derived). */
export function decideCoverage(ledger: ConditionLedger, source: string, kind: string, preferred?: string | null): Coverage {
  const text = compact(source);
  const branches = BRANCHES.filter(b => kind === 'path' ? b.id === 'path' : b.id !== 'path');
  const ordered = preferred ? [...branches.filter(b => b.id === preferred), ...branches.filter(b => b.id !== preferred)] : branches;
  const satisfied: Record<string, string[]> = {};
  let nearest: { branch: string; missing: Requirement[] } | null = null;
  for (const branch of ordered) {
    const missing: Requirement[] = [];
    const ok: string[] = [];
    for (const slot of branch.slots) {
      const requirement = R[slot];
      const cards = [...(ledger.bySlot.get(slot) || []), ...(SLOT_EQUIVALENTS[slot] || []).flatMap(s => ledger.bySlot.get(s) || [])];
      let grounded = false;
      if (requirement.structural) {
        const test = STRUCTURAL_TESTS[slot];
        grounded = Boolean(test && test(text)) || cards.some(c => c.role === 'structural');
      } else {
        // A condition card covers a numeric slot when it declares the value or
        // when its verbatim quote independently witnesses that unit's number.
        grounded = cards.some(c => (c.role === 'given' || c.role === 'derived') ||
          (requirement.unit !== null && witnessedNumbers(c.quote, requirement.unit).length > 0));
      }
      if (grounded) ok.push(slot); else missing.push(requirement);
    }
    satisfied[branch.id] = ok;
    if (!missing.length) return { complete: true, branch: branch.id, nearest: null, satisfied };
    if (!nearest || missing.length < nearest.missing.length) nearest = { branch: branch.id, missing };
  }
  return { complete: false, branch: null, nearest, satisfied };
}

/** User-facing questions are generated from the contract, never by the model. */
export function coverageQuestions(coverage: Coverage, limit = 3): string[] {
  if (coverage.complete || !coverage.nearest) return [];
  const label = BRANCHES.find(b => b.id === coverage.nearest!.branch)?.label || '该图示';
  return coverage.nearest.missing.slice(0, limit).map(r => `${label}还需要：${r.ask}`);
}

/** One condition per line, used as repair feedback for a second extraction. */
export function formatConditionLedger(ledger: ConditionLedger, coverage: Coverage, source: string): string {
  const lines = ledger.cards.map((card, index) => {
    const label = R[card.slot]?.label || card.slot;
    const value = card.value === null ? '（由关系推导/结构条件）' : `= ${card.value}${card.unit ? ` ${card.unit}` : ''}`;
    return `${index + 1}. ${label} ${value}；原文「${card.quote}」`;
  });
  const structural = Object.keys(STRUCTURAL_TESTS)
    .filter(slot => STRUCTURAL_TESTS[slot](compact(source)))
    .map(slot => R[slot]?.label || slot);
  const verdict = coverage.complete
    ? `程序按"画图需要的条件"契约判定：至少一组图示所需的充分条件已全部具备，原题不缺条件，禁止返回 needs_clarification 或向用户索要已给出的条件。`
    : `程序判定尚缺：${coverage.nearest?.missing.map(r => r.label).join('、') || '未知'}；只能就这些条件提问。`;
  return `逐条条件台账（程序已核对原文连续引用、数值与单位，均不是新条件）：\n${lines.join('\n') || '（无）'}\n原文已确认的结构条件：${structural.join('、') || '（无）'}\n${verdict}\n结构槽位（共同起点、相向/同向、同时出发、立即折返、不休息、双方已折返、每步方向）和地点名称字符串不是数值输入，禁止为它们创建 variables、known 或 bindings；只在 conditions 里用 structural 卡给出原文引用。`;
}

export type SuggestedBinding = { target: string; value: number; unit: 'km' | 'h' | 'km/h' | 'count'; quote: string; slot: string };

/** The unit a numeric target must have, matching the engine's binding check. */
export function unitForTarget(target: string): SuggestedBinding['unit'] {
  const field = target.split('/').at(-1)!;
  return field === 'speed_kmh' ? 'km/h' : ['duration_hour', 'departure_hour'].includes(field) ? 'h'
    : ['distance_km', 'length_km', 'first_meeting_from_left_km', 'second_meeting_from_right_km', 'start_km'].includes(field) ? 'km' : 'count';
}

/** Turn verified per-condition cards into candidate bindings for the numeric
 * slots the chosen branch actually needs. Each suggestion still has to pass the
 * engine's evidence, unit, value-consistency and uniqueness checks. */
export function suggestNumericBindings(problem: unknown, ledger: ConditionLedger): SuggestedBinding[] {
  if (ledger.status !== 'verified' || !problem || typeof problem !== 'object') return [];
  const p = problem as any;
  const t = (target: string) => ({ target, unit: unitForTarget(target) });
  const stages = (index: number, field: 'speed_kmh' | 'duration_hour') => {
    const list = p.travelers?.[index]?.stages;
    return Array.isArray(list) ? list.map((_: unknown, i: number) => t(`/travelers/${index}/stages/${i}/${field}`)) : [];
  };
  const mappings: { slot: string; targets: { target: string; unit: SuggestedBinding['unit'] }[]; sharedCard?: boolean }[] = [];
  if (p.kind === 'path') {
    mappings.push({ slot: 'columns', targets: [t('/columns')] }, { slot: 'rows', targets: [t('/rows')] });
  } else if (p.scenario === 'shuttle_classic') {
    mappings.push({ slot: 'first_meeting_from_left', targets: [t('/first_meeting_from_left_km')] },
      { slot: 'second_meeting_from_right', targets: [t('/second_meeting_from_right_km')] });
  } else if (p.scenario === 'shuttle') {
    mappings.push({ slot: 'shuttle_length_km', targets: [t('/length_km')] },
      { slot: 'distance_km', targets: [t('/length_km')] },
      { slot: 'meeting_index', targets: [t('/meeting_index')] },
      { slot: 'speed_first', targets: [t('/travelers/0/speed_kmh')] },
      { slot: 'speed_second', targets: [t('/travelers/1/speed_kmh')] },
      { slot: 'departure_delay', targets: [t('/travelers/0/departure_hour')] });
  } else {
    mappings.push({ slot: 'distance_km', targets: [t('/distance_km'), t('/travelers/1/start_km')], sharedCard: true },
      { slot: 'speed_first', targets: stages(0, 'speed_kmh') },
      { slot: 'speed_second', targets: stages(1, 'speed_kmh') },
      { slot: 'departure_delay', targets: [t('/travelers/0/departure_hour')] },
      { slot: 'stage_duration', targets: stages(0, 'duration_hour') });
  }
  const bySlot = new Map<string, ConditionCard[]>();
  for (const card of ledger.cards) {
    if (card.role !== 'given' || card.value === null || card.unit === null) continue;
    const list = bySlot.get(card.slot) || [];
    list.push(card);
    bySlot.set(card.slot, list);
  }
  const result: SuggestedBinding[] = [];
  for (const mapping of mappings) {
    const cards = (bySlot.get(mapping.slot) || []).filter(card => card.unit === mapping.targets[0]?.unit);
    mapping.targets.forEach((target, index) => {
      const card = mapping.sharedCard ? cards[0] : cards[index];
      if (!card || card.unit !== target.unit || card.value === null) return;
      result.push({ target: target.target, value: card.value, unit: card.unit, quote: card.quote, slot: mapping.slot });
    });
  }
  return result;
}

/** Split the stem into condition-sized clauses for the model to read one by one. */
export function conditionClauses(source: string): string[] {
  return source.replace(/\s+/g, '').split(/(?<=[。；;！？!?])/)
    .map(s => s.trim()).filter(s => s.length > 0 && s.length < 600).slice(0, 40);
}
