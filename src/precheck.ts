/** Deterministic reading of the question text, before any model call.
 *
 * Why this exists: three failure modes were measured as "the model decides
 * something it has no business deciding" --
 *
 *   1. a shape the templates cannot draw (circular track, acceleration,
 *      three travellers, a mid-track U-turn) was quietly flattened into the
 *      two-person straight-line case;
 *   2. a question that never says 相向 or 同向 was answered by picking one;
 *   3. two questions in one sentence were answered as if there were one.
 *
 * Prompt wording did not fix these (see docs/bad-case-attribution.md: round 2
 * made the set worse, not better). They are decidable by looking at the words,
 * so they are decided here, in code, cheaply and testably. The model keeps only
 * the job it is good at: pulling numbers out of a supported question.
 */

export type PrecheckVerdict =
  /** The text states something the templates cannot draw. Do not call the model. */
  | { kind: 'unsupported'; reason: string }
  /** The text is drawable in shape, but a required distinction is genuinely absent. */
  | { kind: 'ambiguous'; question: string }
  /** Nothing found; hand the text to the model. */
  | { kind: 'ok' };

const compact = (text: string): string => text.replace(/\s+/g, '');

/** Shapes the renderer has no template for. Each pattern names the feature so
 * the user is told what is wrong instead of being asked for a missing number. */
const UNSUPPORTED: { test: RegExp; reason: string }[] = [
  { test: /环形|圆形跑道|圆形操场|环湖|绕圈|一圈|跑道周长/, reason: '本题涉及环形跑道，当前只支持一条直线上的两端之间运动。' },
  { test: /匀加速|匀减速|加速度|越来越快|越来越慢|速度每秒增加|速度每秒减少/, reason: '本题涉及加速或减速运动，当前只支持每个阶段内的匀速运动。' },
  // A turn in the middle of the road, not at an endpoint. Two reliable shapes:
  //   "中途/半路/途中…掉头"            -- the position is named by an adverb
  //   "遇到…/经过…立刻掉头往回走"      -- the position is named by an event
  // A bare "…折返" is NOT enough: "到达端点后折返" and "双方都已折返" are both
  // legitimate endpoint shuttles and appear in classic two-encounter problems.
  { test: /(中途|半路|途中|路上|路中间|半道)[^。]{0,12}(掉头|折返|掉转|往回走|返回)/, reason: '本题在路程中途非端点位置折返，当前只支持到达两端端点后折返。' },
  { test: /(遇到|追上|经过|路过)[^。]{0,10}(立刻|马上|随即|便|就)[^。]{0,6}(掉头|折返|掉转|往回走|返回)/, reason: '本题在路程中途非端点位置折返，当前只支持到达两端端点后折返。' },
  { test: /同时问|两个问题|分别求/, reason: '本题一次问了两个问题，当前一次只生成一个问法的图示，请拆成两题。' },
];

/** A sentence can take a feature back: "不是环形跑道，而是直线两端" is an ordinary
 * two-endpoint question. A keyword that only ever appears inside a negation is
 * treated as absent. */
const NEGATED_BEFORE = /(不是|并非|没有|而非|而不是|不属于|不涉及|排除)$/;

function hasAffirmed(text: string, pattern: RegExp): boolean {
  const re = new RegExp(pattern.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const before = text.slice(Math.max(0, match.index - 4), match.index);
    if (!NEGATED_BEFORE.test(before)) return true;
    if (match.index === re.lastIndex) re.lastIndex++;
  }
  return false;
}

/** Third-or-later travellers. Word problems announce their cast as a run of
 * single-syllable names -- 甲、乙、丙三人 / 甲乙丙三人 / 甲、乙、丁各自出发 -- so counting the
 * names in that run is far more reliable than guessing whether a lone 丁 is a
 * person or part of a longer word (丁丁 is a nickname, 甲乙丙丁戊己 are the
 * conventional cast). A repeated character is a nickname, not a new person. */
const CAST_RUN = /[甲乙丙丁戊己](?:[、和与及,，]?[甲乙丙丁戊己]){1,}/g;

function countCast(text: string): number {
  let best = 0;
  for (const [run] of text.matchAll(CAST_RUN)) {
    // 丁丁 collapses to one name; distinct characters are distinct people.
    const unique = new Set([...run].filter((c) => /[甲乙丙丁戊己]/.test(c)));
    // A run like 甲乙丁丁丁 is still 甲乙 and 丁丁 (2 people), so count a
    // repeated character once no matter how many times it repeats.
    best = Math.max(best, unique.size);
  }
  return best;
}

function thirdTraveller(text: string): string | null {
  if (/(三|四|五|多)个?(人|车|船|对象)|三人|四个人/.test(text)) {
    return '题目里有三个及以上的运动对象，当前只支持两人。';
  }
  if (/丙/.test(text)) return '题目里有三个及以上的运动对象（出现了丙），当前只支持两人。';
  if (countCast(text) >= 3) return '题目里有三个及以上的运动对象，当前只支持两人。';
  return null;
}

/** Direction words. 相向 and 同向 are mutually exclusive readings of 相遇.
 * Chinese problems state direction several ways: the adverb (相向/同向), or the
 * route itself ("从西站往东站走，另一人从东站往西站走"). The route form is just as
 * unambiguous as the adverb, so both count as a stated direction. */
const OPPOSITE_WORDS = /相向|迎面|朝对方|相对而行|对着走|向中间|往对方|朝对方走/;
const SAME_WORDS = /同向|追赶|追及|追上|跟在.*后面|朝同一方向|同方向|同一方向/;

/** "从A往B走" paired with "从B往A走" is a closing-in setup, stated without the
 * word 相向. Two distinct place names each appearing as both origin and
 * destination is the signal. */
function hasMirroredRoute(text: string): boolean {
  const routes = [...text.matchAll(/从([^，。]{1,6}?)(?:出发)?(?:往|向|朝)([^，。]{1,6}?)(?:走|行|骑|开|行驶|前进)/g)];
  for (const [, fromA, toA] of routes) {
    for (const [, fromB, toB] of routes) {
      if (fromA === toB && toA === fromB && fromA !== toA) return true;
    }
  }
  return false;
}

export function precheck(source: string, kind: string): PrecheckVerdict {
  const text = compact(source);

  // Path questions have their own shape; none of the journey exclusions apply.
  if (kind === 'path') return { kind: 'ok' };

  for (const rule of UNSUPPORTED) {
    if (hasAffirmed(text, rule.test)) return { kind: 'unsupported', reason: rule.reason };
  }
  // Several question marks do not by themselves mean several questions:
  // "几小时后相遇？相遇处距甲地多少千米？" is one event asked for time *and*
  // position, which one diagram answers. A second question is only a problem
  // when it asks about a *different* event or a quantity after the meeting.
  const secondEvent = /[？?][^？?]{0,40}(相遇后|追上后|相遇之后|到达后|之后|以后)[^？?]{0,30}(多久|多长时间|几小时|多少小时|多远|多少千米|能不能|会)/;
  if (secondEvent.test(text)) {
    return { kind: 'unsupported', reason: '本题在第一次相遇之后又追问了一个问题，属于两个问法，当前一次只生成一个问法的图示，请拆成两题。' };
  }
  const third = thirdTraveller(text);
  if (third) return { kind: 'unsupported', reason: third };

  // Direction ambiguity only matters when the answer depends on it: the text
  // asks for a meeting, but never says whether they close in or one chases.
  const asksMeeting = /相遇|碰到|遇上|碰面/.test(text);
  const hasOpposite = hasAffirmed(text, OPPOSITE_WORDS) || hasMirroredRoute(text);
  const hasSame = hasAffirmed(text, SAME_WORDS);
  if (asksMeeting && !hasOpposite && !hasSame) {
    return {
      kind: 'ambiguous',
      question: '两人是相向而行（朝对方走），还是同向而行（一个追另一个）？方向不同，相遇时间和位置都不同。',
    };
  }

  return { kind: 'ok' };
}
