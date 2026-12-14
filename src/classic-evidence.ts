/** Join already grounded clauses by widening to a verbatim source interval.
 * Numeric facts and the model's branch never change. No calculated answer is
 * supplied to the model, and fragments are never concatenated into a fake quote. */
export function groundClassicEvidence(problem: any, relations: any, source: string): any {
  if (problem?.scenario !== 'shuttle_classic') return problem;
  const turned = problem.two_turned_evidence?.quote;
  if (typeof turned !== 'string' || !source.includes(turned)) return problem;
  const headOn = /(?:第二次|第2次)[^。；;]{0,45}(?:迎面|相向)|(?:迎面|相向)[^。；;]{0,30}(?:第二次|第2次)/;
  if (headOn.test(turned)) return problem;
  const binding = relations?.bindings?.find((item: any) => item.target === '/second_meeting_from_right_km');
  const variable = relations?.variables?.find((item: any) => item.id === binding?.variableId);
  const second = variable?.evidence?.quote;
  if (typeof second !== 'string' || !source.includes(second) || !headOn.test(second)) return problem;
  const firstIndex = source.indexOf(turned), secondIndex = source.indexOf(second);
  const quote = source.slice(Math.min(firstIndex, secondIndex), Math.max(firstIndex + turned.length, secondIndex + second.length));
  if (quote.length > 2000) return problem;
  return { ...problem, two_turned_evidence: { quote } };
}
