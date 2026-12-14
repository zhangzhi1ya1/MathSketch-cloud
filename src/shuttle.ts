/** Exact event-driven motion on a finite segment with immediate reflection.
 * The parser must establish constant speed, immediate turns and no rests from
 * the original question; this module never invents those modelling conditions.
 */

export type ShuttleTraveler = {
  name: string;
  start: 'left' | 'right';
  speed_kmh: number;
  departure_hour: number;
};
export type ShuttleProblem = {
  kind: 'journey';
  scenario: 'shuttle';
  motion: 'shuttle';
  length_km: number;
  travelers: ShuttleTraveler[];
  meeting_index: number;
};
export type ShuttleMeeting = { index: number; time_hour: number; position_km: number };
export type ShuttleLeg = {
  traveler_index: number;
  start_time: number;
  end_time: number;
  start_km: number;
  end_km: number;
  ended_by: 'turn' | 'meeting' | 'departure';
};
export class ShuttleError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message); this.name = 'ShuttleError'; this.code = code;
  }
}

export const SHUTTLE_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['kind', 'scenario', 'motion', 'length_km', 'travelers', 'meeting_index'],
  properties: {
    kind: { type: 'string', const: 'journey' },
    scenario: { type: 'string', const: 'shuttle' },
    motion: { type: 'string', const: 'shuttle' },
    length_km: { type: 'number', exclusiveMinimum: 0, maximum: 1e6 },
    meeting_index: { type: 'integer', minimum: 1, maximum: 8 },
    travelers: { type: 'array', minItems: 2, maxItems: 2, items: {
      type: 'object', additionalProperties: false,
      required: ['name', 'start', 'speed_kmh', 'departure_hour'],
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 12 },
        start: { type: 'string', enum: ['left', 'right'] },
        speed_kmh: { type: 'number', exclusiveMinimum: 0, maximum: 1e6 },
        departure_hour: { type: 'number', minimum: 0, maximum: 1e6 },
      },
    } },
  },
};

function fail(code: string, message: string): never { throw new ShuttleError(code, message); }
function object(value: unknown, keys: string[], where: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('invalid_schema', `${where} 必须是对象。`);
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== keys.length || keys.some(key => !Object.prototype.hasOwnProperty.call(row, key))) fail('invalid_schema', `${where} 含缺失或不允许的字段。`);
  return row;
}
function numeric(value: unknown, positive: boolean, where: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || (positive && value === 0) || value > 1e6) fail('invalid_number', `${where} 必须是${positive ? '正' : '非负'}有限数且不超过 1000000。`);
  return value;
}

export function validateShuttle(value: unknown): ShuttleProblem {
  const raw = object(value, ['kind', 'scenario', 'motion', 'length_km', 'travelers', 'meeting_index'], '往返题目');
  if (raw.kind !== 'journey' || raw.scenario !== 'shuttle' || raw.motion !== 'shuttle') fail('invalid_schema', '往返题型标识不匹配。');
  const length_km = numeric(raw.length_km, true, '两端间距');
  if (!Number.isInteger(raw.meeting_index) || (raw.meeting_index as number) < 1 || (raw.meeting_index as number) > 8) fail('unsupported_range', '当前支持第 1 至第 8 次离散相遇，请明确所求次数。');
  if (!Array.isArray(raw.travelers) || raw.travelers.length !== 2) fail('invalid_schema', '往返题须明确两位运动者。');
  const travelers = raw.travelers.map((value, index): ShuttleTraveler => {
    const traveler = object(value, ['name', 'start', 'speed_kmh', 'departure_hour'], `第 ${index + 1} 人`);
    if (typeof traveler.name !== 'string' || !traveler.name.trim() || traveler.name.length > 12 || /[\u0000-\u001f]/.test(traveler.name)) fail('invalid_schema', '运动者名称必须是 1 至 12 字的可见文字。');
    if (traveler.start !== 'left' && traveler.start !== 'right') fail('invalid_schema', '起点须明确为左端或右端。');
    return { name: traveler.name, start: traveler.start,
      speed_kmh: numeric(traveler.speed_kmh, true, '恒定速度'),
      departure_hour: numeric(traveler.departure_hour, false, '出发时刻') };
  });
  if (travelers[0].start === travelers[1].start) fail('unsupported_conditions', '当前往返模板要求两人分别从两端初始相向出发，请补充两端起点。');
  if (travelers[0].name === travelers[1].name) fail('invalid_schema', '两人的名称须不同。');
  if (Math.min(...travelers.map(t => t.departure_hour)) !== 0) fail('invalid_time_origin', '请将首人出发时刻设为第 0 小时。');
  return { kind: 'journey', scenario: 'shuttle', motion: 'shuttle', length_km, travelers, meeting_index: raw.meeting_index as number };
}

type Q = { n: bigint; d: bigint };
const ZERO: Q = { n: 0n, d: 1n };
function gcd(a: bigint, b: bigint): bigint {
  a = a < 0n ? -a : a; b = b < 0n ? -b : b;
  while (b) { const rest = a % b; a = b; b = rest; }
  return a;
}
function fraction(n: bigint, d = 1n): Q {
  if (!d) fail('invalid_solution', '运动计算出现零分母。');
  if (!n) return ZERO;
  if (d < 0n) { n = -n; d = -d; }
  const divisor = gcd(n, d); n /= divisor; d /= divisor;
  if (n.toString(2).length > 8192 || d.toString(2).length > 8192) fail('unsupported_range', '数值精度超出往返模板预算，请调整单位或简化数值。');
  return { n, d };
}
function q(value: number): Q {
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(String(value))!;
  const decimals = match[3] || '', exponent = Number(match[4] || 0) - decimals.length;
  const numerator = BigInt((match[1] || '') + match[2] + decimals);
  return exponent >= 0 ? fraction(numerator * 10n ** BigInt(exponent)) : fraction(numerator, 10n ** BigInt(-exponent));
}
function add(a: Q, b: Q): Q { return fraction(a.n * b.d + b.n * a.d, a.d * b.d); }
function sub(a: Q, b: Q): Q { return fraction(a.n * b.d - b.n * a.d, a.d * b.d); }
function mul(a: Q, b: Q): Q { return fraction(a.n * b.n, a.d * b.d); }
function div(a: Q, b: Q): Q { return fraction(a.n * b.d, a.d * b.n); }
function cmp(a: Q, b: Q): number { const delta = a.n * b.d - b.n * a.d; return delta < 0n ? -1 : delta > 0n ? 1 : 0; }
function min(a: Q, b: Q): Q { return cmp(a, b) <= 0 ? a : b; }
function signed(value: Q, sign: number): Q { return sign === 1 ? value : { n: -value.n, d: value.d }; }
function number(value: Q): number {
  const sign = value.n < 0n ? -1 : 1;
  const ns = (value.n < 0n ? -value.n : value.n).toString(), ds = value.d.toString();
  const a = ns.slice(0, 16), b = ds.slice(0, 16);
  const result = sign * Number(a) / Number(b) * 10 ** ((ns.length - a.length) - (ds.length - b.length));
  if (!Number.isFinite(result) || (result === 0 && value.n !== 0n)) fail('unsupported_range', '往返结果超出可显示的数值范围，请调整单位。');
  return result;
}
function exact(value: Q): string { return value.d === 1n ? String(value.n) : `${value.n}/${value.d}`; }

type State = { position: Q; speed: Q; direction: number; departure: Q; active: boolean; legTime: Q; legPosition: Q };
function velocity(state: State): Q { return state.active ? signed(state.speed, state.direction) : ZERO; }
function nextBoundary(state: State, now: Q, length: Q): Q {
  if (!state.active) return state.departure;
  const distance = state.direction === 1 ? sub(length, state.position) : state.position;
  if (cmp(distance, ZERO) <= 0) fail('invalid_solution', '折返状态未能离开端点，请补充运动条件。');
  return add(now, div(distance, state.speed));
}

export function solveShuttle(value: unknown) {
  const problem = validateShuttle(value), length = q(problem.length_km);
  const states: State[] = problem.travelers.map(t => ({ position: t.start === 'left' ? ZERO : length,
    speed: q(t.speed_kmh), direction: t.start === 'left' ? 1 : -1,
    departure: q(t.departure_hour), active: t.departure_hour === 0,
    legTime: ZERO, legPosition: t.start === 'left' ? ZERO : length }));
  const meetings: ShuttleMeeting[] = [], meetingExact: { time_hour: string; position_km: string }[] = [];
  const legs: ShuttleLeg[] = [];
  let now = ZERO, reflections = 0, events = 0;
  const finishLeg = (index: number, ended_by: ShuttleLeg['ended_by']) => {
    const state = states[index];
    if (cmp(now, state.legTime) > 0) legs.push({ traveler_index: index,
      start_time: number(state.legTime), end_time: number(now),
      start_km: number(state.legPosition), end_km: number(state.position), ended_by });
    state.legTime = now; state.legPosition = state.position;
  };
  while (meetings.length < problem.meeting_index) {
    if (++events > 1100) fail('unsupported_range', '往返计算超过事件预算，当前不支持此条件，请简化运动过程。');
    const velocities = states.map(velocity);
    const gap = sub(states[1].position, states[0].position), relative = sub(velocities[1], velocities[0]);
    if (gap.n === 0n && relative.n === 0n) fail('ambiguous_meetings', '两人将持续重合，无法将重合期间定义为若干离散次相遇，请明确计数方式。');
    const boundaries = states.map(state => nextBoundary(state, now, length));
    let next = min(boundaries[0], boundaries[1]);
    if (relative.n !== 0n) {
      const offset = div(signed(gap, -1), relative);
      if (cmp(offset, ZERO) > 0) {
        const candidate = add(now, offset);
        if (cmp(candidate, next) <= 0) next = candidate;
      }
    }
    const elapsed = sub(next, now);
    if (cmp(elapsed, ZERO) <= 0) fail('invalid_solution', '往返事件时间未前进，请核对出发与折返条件。');
    for (let i = 0; i < states.length; i++) states[i].position = add(states[i].position, mul(velocities[i], elapsed));
    now = next;
    const atMeeting = cmp(states[0].position, states[1].position) === 0;
    const ownEvent = states.map((state, i) => cmp(boundaries[i], now) === 0);
    for (let i = 0; i < states.length; i++) {
      const state = states[i];
      if (ownEvent[i]) {
        if (state.active) {
          if (++reflections > 1000) fail('unsupported_range', '往返反射超过 1000 次预算，当前不支持此条件。');
          finishLeg(i, 'turn'); state.direction *= -1;
        } else { finishLeg(i, 'departure'); state.active = true; }
      } else if (atMeeting) finishLeg(i, 'meeting');
    }
    if (atMeeting) {
      if (cmp(velocity(states[0]), velocity(states[1])) === 0) fail('ambiguous_meetings', '两人在此后等速同向持续重合，不能当作无限个离散次相遇，请明确计数方式。');
      // Each exact time is visited once; a meeting at one/both turn boundaries
      // is recorded once, then the reflected velocity is used in the next leg.
      meetings.push({ index: meetings.length + 1, time_hour: number(now), position_km: number(states[0].position) });
      meetingExact.push({ time_hour: exact(now), position_km: exact(states[0].position) });
    }
  }
  const latestDeparture = problem.travelers.reduce((time, t) => Math.max(time, t.departure_hour), 0);
  const late = q(latestDeparture), afterLate = cmp(now, late) >= 0 ? sub(now, late) : null;
  return {
    kind: 'journey' as const, scenario: 'shuttle' as const,
    meeting_time_hour: number(now), meeting_position_km: number(states[0].position),
    elapsed_after_last_departure_hour: afterLate === null ? null : number(afterLate),
    meeting_time_exact: exact(now), meeting_position_exact: exact(states[0].position),
    meetings, meetings_exact: meetingExact, legs,
    travelers_distance_km: states.map(state => number(mul(state.speed, cmp(now, state.departure) > 0 ? sub(now, state.departure) : ZERO))),
    reflection_count: reflections,
    message: `从首人出发起第 ${number(now)} 小时，第 ${problem.meeting_index} 次离散相遇。`,
  };
}

export type ClassicShuttleProblem = {
  kind: 'journey';
  scenario: 'shuttle_classic';
  motion: 'shuttle';
  first_meeting_from_left_km: number;
  second_meeting_from_right_km: number;
  two_turned_evidence: { quote: string };
  names: string[];
};

/** Geometry-only special case. Its assumptions are part of the representation,
 * not a universal rule for the second encounter of two reflecting trajectories.
 */
export const SHUTTLE_CLASSIC_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['kind', 'scenario', 'motion', 'first_meeting_from_left_km', 'second_meeting_from_right_km', 'two_turned_evidence', 'names'],
  properties: {
    kind: { type: 'string', const: 'journey' },
    scenario: { type: 'string', const: 'shuttle_classic' },
    motion: { type: 'string', const: 'shuttle' },
    first_meeting_from_left_km: { type: 'number', exclusiveMinimum: 0, maximum: 1e6 },
    second_meeting_from_right_km: { type: 'number', exclusiveMinimum: 0, maximum: 1e6 },
    names: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'string', minLength: 1, maxLength: 12 } },
    two_turned_evidence: { type: 'object', additionalProperties: false, required: ['quote'], properties: {
      quote: { type: 'string', minLength: 1, maxLength: 2000 },
    } },
  },
};

function classicLength(problem: ClassicShuttleProblem): Q {
  return sub(mul(q(3), q(problem.first_meeting_from_left_km)), q(problem.second_meeting_from_right_km));
}

export function validateClassicShuttle(value: unknown): ClassicShuttleProblem {
  const raw = object(value, ['kind', 'scenario', 'motion', 'first_meeting_from_left_km', 'second_meeting_from_right_km', 'two_turned_evidence', 'names'], '经典往返题目');
  if (raw.kind !== 'journey' || raw.scenario !== 'shuttle_classic' || raw.motion !== 'shuttle') fail('invalid_schema', '经典往返题型标识不匹配。');
  const first = numeric(raw.first_meeting_from_left_km, true, '第一次相遇距左端距离');
  const second = numeric(raw.second_meeting_from_right_km, true, '第二次相遇距右端距离');
  if (!Array.isArray(raw.names) || raw.names.length !== 2 || raw.names.some(name => typeof name !== 'string' || !name.trim() || name.length > 12 || /[\u0000-\u001f]/.test(name)) || raw.names[0] === raw.names[1]) fail('invalid_schema', '请提供两个不同的运动者名称。');
  const proof = object(raw.two_turned_evidence, ['quote'], '双方折返依据');
  if (typeof proof.quote !== 'string' || !proof.quote.trim() || proof.quote.length > 2000) fail('unsupported_conditions', '经典几何图需要明确的原文运动条件。');
  const text = proof.quote.normalize('NFKC').replace(/\s+/g, '');
  const secondHeadOn = /(?:第二次|第2次)[^。；;]{0,45}(?:迎面|相向)|(?:迎面|相向)[^。；;]{0,30}(?:第二次|第2次)/.test(text);
  const bothTurned = /(?:两人|双方|二人|甲乙|各自|均|都)[^。；;]{0,30}(?:折返|返回|往回|转身|掉头)/.test(text);
  const negated = /(?:不|未|没有|并非|并未|尚未|无需)(?:(?:都|均|双方|两人|二人|已经|已|曾|能|会|再|立即|马上|一起|同时|是)){0,3}(?:折返|返回|迎面|相向)/.test(text);
  if (!secondHeadOn || !bothTurned || negated) fail('unsupported_conditions', '仅在第二次是迎面相遇且双方此前均已折返时，才能使用此几何关系；请补充这些条件。');
  const problem: ClassicShuttleProblem = { kind: 'journey', scenario: 'shuttle_classic', motion: 'shuttle',
    first_meeting_from_left_km: first, second_meeting_from_right_km: second,
    two_turned_evidence: { quote: proof.quote }, names: [...raw.names] as string[] };
  const length = classicLength(problem), firstQ = q(first), secondQ = q(second);
  if (cmp(length, ZERO) <= 0 || cmp(firstQ, length) >= 0 || cmp(secondQ, length) >= 0 ||
      cmp(mul(q(3), firstQ), length) <= 0 || cmp(mul(q(3), firstQ), mul(q(2), length)) >= 0) {
    fail('unsupported_conditions', '给定距离不满足第二次前双方均已折返的内部迎面相遇条件；端点相遇或先发生追上时需补充完整运动信息。');
  }
  return problem;
}

export function solveClassicShuttle(value: unknown) {
  const problem = validateClassicShuttle(value), lengthQ = classicLength(problem);
  const firstQ = q(problem.first_meeting_from_left_km), secondQ = sub(lengthQ, q(problem.second_meeting_from_right_km));
  const length = number(lengthQ), first = number(firstQ), second = number(secondQ);
  const legs = [
    { traveler_index: 0, phase: 'outbound', start_km: 0, end_km: first, ended_by: 'meeting' },
    { traveler_index: 0, phase: 'outbound', start_km: first, end_km: length, ended_by: 'turn' },
    { traveler_index: 0, phase: 'return', start_km: length, end_km: second, ended_by: 'meeting' },
    { traveler_index: 1, phase: 'outbound', start_km: length, end_km: first, ended_by: 'meeting' },
    { traveler_index: 1, phase: 'outbound', start_km: first, end_km: 0, ended_by: 'turn' },
    { traveler_index: 1, phase: 'return', start_km: 0, end_km: second, ended_by: 'meeting' },
  ].map(leg => ({ ...leg, start_time: null, end_time: null }));
  return {
    kind: 'journey' as const, scenario: 'shuttle_classic' as const, geometry_only: true,
    length_km: length, length_exact: exact(lengthQ),
    first_meeting_position_km: first, second_meeting_position_km: second,
    meeting_time_hour: null, elapsed_after_last_departure_hour: null,
    meeting_position_km: second,
    meetings: [{ index: 1, time_hour: null, position_km: first }, { index: 2, time_hour: null, position_km: second }],
    legs, travelers_distance_km: [number(sub(mul(q(2), lengthQ), secondQ)), number(add(lengthQ, secondQ))],
    message: '已按两次迎面相遇且双方均折返绘制空间关系；未提供绝对速度，不能确定相遇小时数。',
  };
}
