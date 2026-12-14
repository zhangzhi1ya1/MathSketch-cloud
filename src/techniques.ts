/** Fixed diagram selection, version 1.
 *
 * These are geometry templates, not instructions to apply a memorized formula:
 * - meeting_sum places the two simultaneous travelled segments end to end;
 * - chase_gap aligns same-direction positions so their difference is visible;
 * - headstart separates the earlier solo segment from simultaneous movement;
 * - staged_motion preserves changes of speed and waits as separate segments;
 * - shuttle_unfold is restricted to the independently guarded classic model.
 *   Only two interior head-on meetings with both first turns completed support
 *   its 1L/3L comparison. A generic second encounter can instead be an overtake.
 * - shuttle_legs preserves actual reflections and never asserts a 3L shortcut.
 *
 * Sources and applicability proof: docs/techniques-sources.md.
 * Neither model output nor context can request a strategy or template version.
 */
import { validateClassicShuttle, validateShuttle } from './shuttle.ts';

export type TechniqueId = 'path_grid' | 'meeting_sum' | 'chase_gap' | 'headstart' |
  'staged_motion' | 'shuttle_unfold' | 'shuttle_legs';
export type TechniquePlan = { id: TechniqueId; templateVersion: '1' };

export class TechniqueError extends Error {
  code: string;
  /** Template selection runs after the facts are already fixed. A failure here
   * is a render-layer rejection, not a model reading error. */
  stage = 'render' as const;
  constructor(message: string) {
    super(message); this.name = 'TechniqueError'; this.code = 'UNSUPPORTED_TECHNIQUE';
  }
}
function fail(message: string): never { throw new TechniqueError(message); }
function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
function finite(value: unknown, minimum = 0): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= minimum;
}
function plan(id: TechniqueId): TechniquePlan { return { id, templateVersion: '1' }; }

/** Called after strict problem validation. Local shape checks also prevent an
 * unknown or partial branch from silently selecting a plausible-looking image.
 * solution/context intentionally do not influence version-1 strategy selection.
 * Generic shuttles always use actual legs; only the guarded classic case unfolds.
 */
export function chooseTechnique(problem: unknown, _solution?: unknown, _context?: unknown): TechniquePlan {
  if (!record(problem)) fail('题目结构不完整，无法选择教学图模板，请补充条件。');
  if (problem.kind === 'path') {
    if (!Number.isInteger(problem.columns) || !Number.isInteger(problem.rows) ||
        !finite(problem.columns, 1) || !finite(problem.rows, 1) ||
        !Array.isArray(problem.moves) || problem.moves.length !== 2 ||
        new Set(problem.moves).size !== 2 || !problem.moves.includes('right') || !problem.moves.includes('up')) {
      fail('路径网格需要明确的行列数及向右、向上移动规则。');
    }
    for (const point of [problem.start, problem.end]) {
      if (!record(point) || !Number.isInteger(point.x) || !Number.isInteger(point.y) ||
          !finite(point.x) || !finite(point.y) || point.x > problem.columns || point.y > problem.rows) {
        fail('路径网格需要范围内的起终点坐标。');
      }
    }
    return plan('path_grid');
  }
  if (problem.kind !== 'journey') fail('当前没有此题型对应的教学图模板，请补充路径或行程条件。');
  if (problem.scenario === 'shuttle_classic') {
    // This verifies the strict interior/both-turned criterion as well as the
    // classic model's evidence guard; "second meeting" alone is insufficient.
    try { validateClassicShuttle(problem); }
    catch { fail('经典往返展开图的两次迎面相遇、双方折返或距离条件未通过校验，请补充条件。'); }
    return plan('shuttle_unfold');
  }
  if (problem.scenario === 'shuttle') {
    try { validateShuttle(problem); }
    catch { fail('往返分程图需要完整的两端起点、恒定速度、出发时刻与相遇次数。'); }
    return plan('shuttle_legs');
  }
  const commonOrigin = problem.scenario === 'same_origin_chase';
  if (!['meeting', 'chase', 'delayed', 'multistage', 'same_origin_chase'].includes(problem.scenario as string) ||
      !['opposite', 'same'].includes(problem.motion as string) ||
      (commonOrigin ? problem.distance_km !== 0 : !finite(problem.distance_km, Number.MIN_VALUE)) ||
      !Array.isArray(problem.travelers) || problem.travelers.length !== 2) {
    fail('当前行程结构没有对应的固定模板，请补充明确的方向和运动过程。');
  }
  const travelers = problem.travelers;
  for (const traveler of travelers) {
    if (!record(traveler) || !finite(traveler.departure_hour) ||
        !Array.isArray(traveler.stages) || !traveler.stages.length || traveler.stages.length > 12) {
      fail('行程图需要明确每人的出发时刻与各阶段。');
    }
    for (const stage of traveler.stages) {
      if (!record(stage) || !finite(stage.speed_kmh) ||
          (stage.duration_hour !== null && !finite(stage.duration_hour, Number.MIN_VALUE))) {
        fail('行程阶段需要非负速度及正的持续时间，末段可不限定时长。');
      }
    }
  }
  const departures = travelers.map(t => (t as Record<string, unknown>).departure_hour as number);
  if (Math.min(...departures) !== 0) fail('请从首人出发时刻开始统一计时后再选择图示。');
  if (commonOrigin) {
    if (problem.motion !== 'same' || departures[0] <= 0 || departures[1] !== 0 ||
        travelers.some(t => (t as Record<string, unknown>).start_km !== 0 || (t as Record<string, unknown>).direction !== 1) ||
        !record(problem.origin) || typeof problem.origin.place !== 'string' || !problem.origin.place.trim() ||
        !record(problem.origin.evidence) || typeof problem.origin.evidence.quote !== 'string' || !problem.origin.evidence.quote.trim()) {
      fail('同起点追及图需要明确共同地点、同向与先后出发的完整条件。');
    }
  }
  // An actual phase boundary has priority over the coarse scenario label and
  // departure difference, so delayed multi-stage input never loses a phase.
  if (problem.scenario === 'multistage' || travelers.some(t => (t as Record<string, any>).stages.length > 1)) return plan('staged_motion');
  if (departures[0] !== departures[1]) return plan('headstart');
  if (problem.scenario === 'delayed') fail('先后出发图需要不同的出发时刻，请补充提前或延后的时间。');
  if (problem.motion === 'same') return plan('chase_gap');
  if (problem.motion === 'opposite') return plan('meeting_sum');
  return fail('当前条件没有唯一对应的固定图示技巧，请补充题目。');
}
