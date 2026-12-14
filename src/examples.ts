/** Developer-authored, manually verified example questions.
 *
 * These are the two built-in UI examples. Their fact structures and expected
 * answers were derived by hand (160 km and 8 routes respectively), so a match
 * can skip model inference entirely. This is NOT a cache of model output: the
 * facts below are program data, still pass validateEnvelope / validateProblem,
 * solve, chooseTechnique and renderSvg, and cannot influence any other input.
 * Evaluation scripts disable this path to keep their real-inference records.
 * Optional obstacles and required points are hand-verified program facts, not
 * contract requirements, so the per-condition ledger covers declared slots only.
 */
import type { ConditionCard } from './conditions.ts';

export type VerifiedExample = {
  id: string;
  kind: 'journey' | 'path';
  text: string;
  problem: Record<string, unknown>;
  cards: ConditionCard[];
  annotation: string;
};

export const VERIFIED_EXAMPLES: VerifiedExample[] = [
  {
    id: 'classic_two_meetings',
    kind: 'journey',
    text: '甲、乙分别从A、B两地同时相向出发，各自速度不变，到达端点立即折返，全程不休息。第一次相遇处距A地70千米，第二次迎面相遇处距B地50千米，第二次相遇前两人都已到过对方的出发点并折返。A、B两地相距多少千米？',
    problem: { kind: 'journey', scenario: 'shuttle_classic', motion: 'shuttle',
      first_meeting_from_left_km: 70, second_meeting_from_right_km: 50,
      names: ['甲', '乙'], two_turned_evidence: { quote: '第二次迎面相遇处距B地50千米，第二次相遇前两人都已到过对方的出发点并折返' } },
    cards: [
      { quote: '第一次相遇处距A地70千米', slot: 'first_meeting_from_left', value: 70, unit: 'km', role: 'given' },
      { quote: '第二次迎面相遇处距B地50千米', slot: 'second_meeting_from_right', value: 50, unit: 'km', role: 'given' },
      { quote: '第二次相遇前两人都已到过对方的出发点并折返', slot: 'both_turned', value: null, unit: null, role: 'structural' },
      { quote: '同时相向出发', slot: 'departure_together', value: null, unit: null, role: 'structural' },
      { quote: '到达端点立即折返', slot: 'immediate_return', value: null, unit: null, role: 'structural' },
      { quote: '全程不休息', slot: 'no_rest', value: null, unit: null, role: 'structural' },
    ],
    annotation: '3×70−50=160 千米；第二次迎面点距A地110千米；绝对速度和小时数仍未知。',
  },
];

/** Exact, image-free, single-kind match only. Normalisation is whitespace-only. */
export function findVerifiedExample(kind: string, text: string, image?: string | null): VerifiedExample | null {
  if (!text || image || !['path', 'journey'].includes(kind)) return null;
  const normalized = text.trim();
  return VERIFIED_EXAMPLES.find(example => example.kind === kind && example.text === normalized) ?? null;
}
