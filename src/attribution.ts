/** Bad-case attribution: turn "the picture is wrong" into "this stage is wrong".
 *
 * A failure can only be attributed once we know *what the question needed*, so
 * every fixture carries an `expect` block with three independently checkable
 * facts:
 *
 *   expect.outcome          'solved' | 'clarify' | 'reject'
 *                           Did the program draw, ask for conditions, or refuse?
 *   expect.facts            (solved only) the hand-derived problem structure
 *   expect.answer           (solved only) the hand-computed numeric answer
 *
 * Three probes then run in a fixed order, and the first one that fails names
 * the stage:
 *
 *   probe A  model      -- parseWithModel(kind, text) with fast path off.
 *                          If it clarifies when the question is solvable, or
 *                          solves when the question must be rejected, or its
 *                          problem disagrees with expect.facts, the model read
 *                          the text wrong. Overrides are not consulted.
 *
 *   probe B  solver     -- solve(expect.facts) with the *hand-derived* facts.
 *                          The model is bypassed entirely. If the program still
 *                          cannot produce expect.answer from correct facts, the
 *                          deterministic math is wrong, not the reading.
 *
 *   probe C  render     -- chooseTechnique + renderSvg on the same verified
 *                          facts. Only reached when A and B both pass, so a
 *                          failure here is the template's fault.
 *
 * Numeric equality is compared on the engine's exact rational form when the
 * fixture provides `*_exact` (e.g. "8/3"), otherwise with a 1e-9 relative
 * tolerance. The scale comes from the expected value, so 0 and 0 compare equal.
 *
 * This module never calls a model on its own; the caller injects a `parse`
 * function so tests can pass a stub and the CLI can pass the real local parser.
 */

export type ExpectedOutcome = 'solved' | 'clarify' | 'reject';

export type FixtureExpect = {
  /** What a correct system must do with this question. */
  outcome: ExpectedOutcome;
  /** Hand-derived problem structure. Required when outcome is 'solved'. */
  facts?: Record<string, unknown>;
  /** Hand-computed answer fields, compared against solve() output. */
  answer?: Record<string, unknown>;
  /** Template the renderer must pick. Compared against chooseTechnique(). */
  template?: string | null;
  /** Optional substrings (any one suffices) that must appear in a clarification
   * question. Multiple spellings are allowed because the model may phrase the
   * same missing slot differently ("多少" / "几") without being wrong. */
  clarify_mentions?: string[] | string | null;
  /** Optional substrings (any one suffices) that must appear in a rejection. */
  reject_mentions?: string[] | string | null;
};

export type ParseCall = (kind: string, text: string) => Promise<{
  status: 'ok' | 'needs_clarification';
  problem: unknown;
  questions: string[];
}>;

export type AttributionInput = {
  id: string;
  kind: 'journey' | 'path';
  text: string;
  expect: FixtureExpect;
};

export type ProbeResult = {
  name: 'model' | 'solver' | 'render';
  ran: boolean;
  passed: boolean | null;
  detail: string;
  differences?: string[];
};

export type AttributionRecord = {
  id: string;
  /** model / solver / render when something failed, null when everything passed. */
  root_cause: 'model' | 'solver' | 'render' | null;
  /** One sentence a human can read without opening the JSON. */
  reason: string;
  verdict: 'pass' | 'fail' | 'unverified';
  probes: ProbeResult[];
  observed: Record<string, unknown>;
};

const relClose = (actual: unknown, expected: number) =>
  typeof actual === 'number' && Number.isFinite(actual) &&
  Math.abs(actual - expected) <= 1e-9 * Math.max(1, Math.abs(expected));

/** True when any advertised spelling appears; an empty list means "any
 * non-empty text is acceptable". */
const mentionsAny = (text: string, needles?: string[] | string | null): boolean => {
  const list = typeof needles === 'string' ? [needles] : needles || [];
  if (!list.length) return Boolean(text.trim());
  return list.some((needle) => text.includes(needle));
};

/** Exact string form first (handles 1/3 without float drift), then tolerance. */
const numberMatches = (actual: unknown, expected: unknown, exact?: unknown) => {
  if (typeof expected !== 'number') return actual === expected;
  if (typeof exact === 'string' && typeof actual === 'number') {
    // The engine reports meeting_time_exact as "n" or "n/d"; accept either form.
    if (exact === String(actual)) return true;
  }
  return relClose(actual, expected);
};

/** Depth-first structural diff. Arrays keep order except `moves`, which is a
 * set of allowed directions and has no sequence meaning. */
export function diffFacts(actual: unknown, expected: unknown, at = 'problem'): string[] {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return [at];
    if (actual.length !== expected.length) return [`${at} (length ${actual.length} ≠ ${expected.length})`];
    if (at.endsWith('.moves')) {
      const a = [...actual].map(String).sort().join(',');
      const b = [...expected].map(String).sort().join(',');
      return a === b ? [] : [at];
    }
    return expected.flatMap((value, index) => diffFacts(actual[index], value, `${at}[${index}]`));
  }
  if (expected && typeof expected === 'object') {
    if (!actual || typeof actual !== 'object') return [at];
    return Object.entries(expected as Record<string, unknown>)
      .flatMap(([key, value]) => diffFacts((actual as Record<string, unknown>)[key], value, `${at}.${key}`));
  }
  if (typeof expected === 'number') return relClose(actual, expected) ? [] : [at];
  return actual === expected ? [] : [at];
}

/** Compare only the answer fields the fixture declares. */
export function diffAnswer(actual: Record<string, unknown>, expected: Record<string, unknown>): string[] {
  return Object.entries(expected).flatMap(([key, value]) => {
    const exactKey = `${key.replace(/_hour$|_km$/, '')}_exact`;
    const exact = actual[exactKey];
    return numberMatches(actual[key], value, exact) ? [] : [key];
  });
}

/**
 * Run the three probes for one fixture.
 *
 * Order matters: the model probe runs first because everything downstream is
 * meaningless if the facts are wrong. The solver probe deliberately re-uses
 * `expect.facts`, so it can fail even when the model probe passed -- that is
 * exactly the "model read it right, the math is wrong" case.
 */
export async function attribute(
  fixture: AttributionInput,
  deps: {
    parse: ParseCall;
    solve: (problem: any) => any;
    chooseTechnique: (problem: any) => { id: string };
    renderSvg: (problem: any, result: any) => string;
  },
): Promise<AttributionRecord> {
  const { expect } = fixture;
  const probes: ProbeResult[] = [];
  const observed: Record<string, unknown> = {};

  // ---- probe A: what did the model hand us? -------------------------------
  let modelOk = false;
  try {
    const envelope = await deps.parse(fixture.kind, fixture.text);
    observed.model_questions = envelope.questions;
    const questions = Array.isArray(envelope.questions) ? envelope.questions.join(' ') : '';
    if (expect.outcome === 'clarify') {
      const mentioned = mentionsAny(questions, expect.clarify_mentions);
      modelOk = envelope.status === 'needs_clarification' && !envelope.problem && mentioned;
      observed.model_status = envelope.status;
      probes.push({ name: 'model', ran: true, passed: modelOk,
        detail: modelOk ? '正确请求补充条件'
          : envelope.status !== 'needs_clarification' ? `应请求补充条件，实际 status=${envelope.status}`
          : `请求了补充，但没问到缺失的槽位：${questions.slice(0, 80)}` });
    } else if (expect.outcome === 'reject') {
      // A reject case has a *supported* question that the parser should have
      // declined. Any non-ok answer counts as a refusal, but a clarification
      // that asks for unrelated numbers is still wrong reasoning: it means the
      // model did not recognise the unsupported feature at all.
      const rejected = envelope.status !== 'ok' || !envelope.problem;
      const mentioned = mentionsAny(questions, expect.reject_mentions);
      modelOk = rejected && mentioned;
      observed.model_status = envelope.status;
      probes.push({ name: 'model', ran: true, passed: modelOk,
        detail: modelOk ? '正确拒绝/指出不支持的条件'
          : rejected ? `虽未生成，但未指出不支持的原因：${questions.slice(0, 80)}`
          : '应拒绝生成，却输出了可绘制的题目结构' });
    } else {
      if (envelope.status !== 'ok' || !envelope.problem) {
        observed.model_status = envelope.status;
        probes.push({ name: 'model', ran: true, passed: false,
          detail: `应能画出图，模型却返回 status=${envelope.status}：${questions.slice(0, 80)}` });
      } else {
        const differences = diffFacts(envelope.problem, expect.facts);
        observed.model_problem = envelope.problem;
        modelOk = differences.length === 0;
        probes.push({ name: 'model', ran: true, passed: modelOk,
          detail: modelOk ? '关键参数与人工标注一致' : `关键参数不一致：${differences.join('、')}`,
          differences });
      }
    }
  } catch (error: any) {
    const code = error?.code || 'PARSE_FAILED';
    if (expect.outcome === 'reject') {
      const message = String(error?.message || '');
      observed.model_questions = [message];
      const mentioned = mentionsAny(message, expect.reject_mentions);
      modelOk = (error?.stage === 'model' || code === 'UNSUPPORTED_EVIDENCE') && mentioned;
      observed.model_error = { code, stage: error?.stage ?? null, message: message.slice(0, 200) };
      probes.push({ name: 'model', ran: true, passed: modelOk,
        detail: modelOk ? `正确拒绝（${code}）` : `拒绝原因不符：${code}` });
    } else {
      observed.model_error = { code, stage: error?.stage ?? null, message: String(error?.message || '').slice(0, 200) };
      probes.push({ name: 'model', ran: true, passed: false, detail: `解析抛错 ${code}` });
    }
  }

  // A failure already found at the model stage stops here: solver/render
  // cannot be blamed for a problem the model never got right.
  if (!modelOk) {
    return {
      id: fixture.id, root_cause: 'model', verdict: 'fail',
      reason: summaryReason('model', probes[0].detail),
      probes, observed,
    };
  }

  // A question that should be clarified or rejected has no facts to solve.
  if (expect.outcome !== 'solved' || !expect.facts) {
    return { id: fixture.id, root_cause: null, verdict: 'pass', reason: '拒绝/澄清行为符合预期', probes, observed };
  }

  // ---- probe B: can the program solve hand-derived facts? -----------------
  let result: any;
  try {
    result = deps.solve(structuredClone(expect.facts));
    observed.solution = result;
    const differences = diffAnswer(result, expect.answer || {});
    if (differences.length) {
      probes.push({ name: 'solver', ran: true, passed: false,
        detail: `标准参数下答案不符：${differences.join('、')}`, differences });
      return {
        id: fixture.id, root_cause: 'solver', verdict: 'fail',
        reason: summaryReason('solver', `用人工核实的事实求解，${differences.join('、')} 仍不符`),
        probes, observed,
      };
    }
    probes.push({ name: 'solver', ran: true, passed: true, detail: '标准参数下答案与人工标注一致' });
  } catch (error: any) {
    probes.push({ name: 'solver', ran: true, passed: false,
      detail: `标准参数下求解抛错：${error?.code || error?.name || 'UNKNOWN'}` });
    return {
      id: fixture.id, root_cause: 'solver', verdict: 'fail',
      reason: summaryReason('solver', `用人工核实的事实求解仍失败（${error?.code || 'UNKNOWN'}）`),
      probes, observed,
    };
  }

  // ---- probe C: does the template draw those facts? -----------------------
  try {
    const plan = deps.chooseTechnique(structuredClone(expect.facts));
    observed.template = plan.id;
    if (expect.template && plan.id !== expect.template) {
      probes.push({ name: 'render', ran: true, passed: false,
        detail: `模板选择不符：期望 ${expect.template}，实际 ${plan.id}` });
      return {
        id: fixture.id, root_cause: 'render', verdict: 'fail',
        reason: summaryReason('render', `事实正确但选了 ${plan.id}，期望 ${expect.template}`),
        probes, observed,
      };
    }
    const svg = deps.renderSvg(structuredClone(expect.facts), result);
    if (typeof svg !== 'string' || !svg.startsWith('<svg') || svg.length < 100) {
      probes.push({ name: 'render', ran: true, passed: false, detail: 'SVG 输出为空或结构异常' });
      return {
        id: fixture.id, root_cause: 'render', verdict: 'fail',
        reason: summaryReason('render', '事实正确，但模板未输出有效 SVG'),
        probes, observed,
      };
    }
    probes.push({ name: 'render', ran: true, passed: true, detail: `模板 ${plan.id} 正常出图` });
  } catch (error: any) {
    probes.push({ name: 'render', ran: true, passed: false,
      detail: `标准参数下渲染抛错：${error?.code || error?.name || 'UNKNOWN'}` });
    return {
      id: fixture.id, root_cause: 'render', verdict: 'fail',
      reason: summaryReason('render', `事实正确，但渲染失败（${error?.code || 'UNKNOWN'}）`),
      probes, observed,
    };
  }

  return { id: fixture.id, root_cause: null, verdict: 'pass', reason: '三环全部通过', probes, observed };
}

const STAGE_LABEL = { model: '模型提取', solver: '确定性求解', render: '模板渲染' } as const;

function summaryReason(stage: 'model' | 'solver' | 'render', detail: string): string {
  return `${STAGE_LABEL[stage]}环节出错：${detail}`;
}

/** Which single upgrade a failing record asks for, in priority order. */
export function suggestedFix(record: AttributionRecord): string {
  switch (record.root_cause) {
    case 'model': return '改提示词或条件卡说明后，用同一题集复跑';
    case 'solver': return '改求解/校验规则后，直接复跑 solver 探针';
    case 'render': return '改模板后，只复跑 render 探针，不必重跑模型';
    default: return '无需修复';
  }
}

export function formatReport(records: AttributionRecord[]): string {
  const lines: string[] = [];
  const passed = records.filter(r => r.verdict === 'pass').length;
  const failed = records.filter(r => r.verdict === 'fail').length;
  const unverified = records.filter(r => r.verdict === 'unverified').length;
  lines.push(`共 ${records.length} 题：通过 ${passed}，失败 ${failed}` + (unverified ? `，未校验 ${unverified}` : ''));
  for (const record of records) {
    const mark = record.verdict === 'pass' ? 'PASS' : record.verdict === 'unverified' ? 'N/A ' : `FAIL[${record.root_cause}]`;    lines.push(`- ${mark} ${record.id} — ${record.reason}`);
  }
  const causes = records.filter(r => r.root_cause).map(r => r.root_cause!);
  if (causes.length) {
    const tally = new Map<string, number>();
    for (const cause of causes) tally.set(cause, (tally.get(cause) || 0) + 1);
    lines.push('归因分布：' + [...tally].map(([k, v]) => `${STAGE_LABEL[k as keyof typeof STAGE_LABEL]} ${v}`).join('，'));
  }
  return lines.join('\n');
}
