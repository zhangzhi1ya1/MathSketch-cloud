/** Source-only reconciliation. No fixture IDs, supplied answers or math solving.
 * Every repaired field is reported, so a system repair is not model accuracy.
 */
import type {DrawingFacts, EventKind} from './drawing-facts.ts';
export type DrawingRepair = {field: string; reason: string; before: unknown; after: unknown};
const ordinal = (text: string): number | null => {
  if (/^\d+$/.test(text)) return Number(text);
  const digits: Record<string, number> = {一:1, 二:2, 三:3, 四:4, 五:5, 六:6, 七:7, 八:8, 九:9, 十:10};
  if (text in digits) return digits[text];
  const parts = text.split('十');
  if (parts.length === 2 && parts.every(s => !s || s in digits)) return (parts[0] ? digits[parts[0]] : 1) * 10 + (parts[1] ? digits[parts[1]] : 0);
  return null;
};
const place = (s: string) => s.replace(/^([A-E甲乙])地$/, '$1');
const position = (quote: string) => /(?:距|离)([A-E甲乙](?:地)?|[^，。\d]{1,3}地)\s*(\d+(?:\.\d+)?)(千米|公里|米|km|m)/u.exec(quote);
const indices = (quote: string) => [...quote.matchAll(/第([\d一二三四五六七八九十]+)次(?:迎面)?相遇/g)]
  .map(m => ordinal(m[1])).filter((n): n is number => n !== null);
const lengthUnit = (s: string): 'm' | 'km' => s === '米' || s === 'm' ? 'm' : 'km';
export function groundDrawingFacts(value: DrawingFacts, source: string, repairs: DrawingRepair[] = []): DrawingFacts {
  const f = structuredClone(value);
  const edit = (field: string, before: unknown, after: unknown, reason: string) => {
    if (JSON.stringify(before) !== JSON.stringify(after)) repairs.push({field, before, after, reason});
  };
  for (const k of ['left', 'right'] as const) {
    const p = place(f.endpoints[k]);
    edit(`endpoints.${k}`, f.endpoints[k], p, '地点后缀归一化'); f.endpoints[k] = p;
  }
  if (/直跑道|跑道两端/.test(source) && !/[AB]/.test(source)) {
    for (const [k, p] of [['left', 'A'], ['right', 'B']] as const) {
      edit(`endpoints.${k}`, f.endpoints[k], p, '无端点名的直跑道使用示意坐标A/B，不是新增原题条件'); f.endpoints[k] = p;
    }
  }
  for (const [i, t] of f.travelers.entries()) if (/^[甲乙]车$/.test(t.name) && source.includes(t.name[0])) {
    edit(`travelers[${i}].name`, t.name, t.name[0], '甲车/甲为同一运动者别名'); t.name = t.name[0];
  }
  const full = /(?:两地|两端|AB)[^，。；]{0,8}?(?:相距|距离(?:为)?)\s*(\d+(?:\.\d+)?)(千米|公里|米|km|m)/.exec(source) ||
    /(?:一条长|跑道长)\s*(\d+(?:\.\d+)?)(米|m)/.exec(source);
  if (full) {
    const distance = Number(full[1]), unit = lengthUnit(full[2]);
    edit('endpoints.distance', f.endpoints.distance, distance, '原文明确总路段距离（保持原单位）');
    edit('endpoints.unit', f.endpoints.unit, unit, '原文距离单位'); f.endpoints.distance = distance; f.endpoints.unit = unit;
  }
  for (const [i, e] of f.events.entries()) {
    if (e.reference) {
      const ref = place(e.reference); edit(`events[${i}].reference`, e.reference, ref, '测量参照地点别名'); e.reference = ref;
    }
    const ns = indices(e.quote);
    if (e.type === 'meeting' && ns.length === 1) {
      edit(`events[${i}].index`, e.index, ns[0], '原文明确相遇次数'); e.index = ns[0];
    }
    const p = position(e.quote);
    if (p && (e.type === 'meeting' || e.type === 'overtake')) {
      const fields = {reference: place(p[1]), distance: Number(p[2]), unit: lengthUnit(p[3])};
      for (const k of ['reference', 'distance', 'unit'] as const) edit(`events[${i}].${k}`, e[k], fields[k], '相遇/追上原文明确的测量参照与距离');
      Object.assign(e, fields);
    } else if (e.distance !== null && (e.type !== 'meeting' && e.type !== 'overtake' || !e.reference || !e.unit)) {
      for (const k of ['distance', 'reference', 'unit'] as const) {
        edit(`events[${i}].${k}`, e[k], null, '此数字不是已知相遇坐标，原条件仍保留在引文'); e[k] = null;
      }
    }
    // A delay is not an endpoint stop. Keep the delay verbatim as a condition.
    if (e.type === 'wait' && /出发/.test(e.quote) && !/停留|休息|等候/.test(e.quote)) {
      edit(`events[${i}].type`, e.type, 'condition', '先后出发不是途中停留'); e.type = 'condition';
    }
  }
  const clauses = source.split(/[，。；;！？!?]/u).map(s => s.trim()).filter(Boolean);
  const add = (type: EventKind, quote: string, index: number | null = null) => {
    if (f.events.some(e => e.type === type && e.quote === quote && (index === null || e.index === index))) return;
    const p = position(quote), hasPosition = !!p && (type === 'meeting' || type === 'overtake');
    const event: DrawingFacts['events'][number] = {type, index, quote,
      reference: hasPosition ? place(p![1]) : null, distance: hasPosition ? Number(p![2]) : null,
      unit: hasPosition ? lengthUnit(p![3]) : null, directions: ['unknown', 'unknown']};
    edit(`events[${f.events.length}]`, null, event, '补回原文明确事件/问法，不推算未知位置'); f.events.push(event);
  };
  for (const q of clauses) {
    for (const index of indices(q)) if (!f.events.some(e => e.type === 'meeting' && e.index === index)) add('meeting', q, index);
    if (/(?:立即|马上|立刻)?(?:返回|折返|折回|掉头)/.test(q)) add('turn', q);
    if (/追上/.test(q) && !/[？?]|多少|最后一次/.test(q)) add('overtake', q);
    if (/停留/.test(q) && !/不(?:做)?停留/.test(q)) add('wait', q);
    if (/减速|提速|速度.*增加/.test(q)) add('speed_change', q);
    if (/分钟|小时|四等分|标志桶|相距|全程|速度|距离|离开.*\d+(?:米|千米)/.test(q)) add('condition', q);
  }
  // Original source order, not inferred chronological order. Log the permutation.
  const order = f.events.map((_, i) => i).sort((a, b) => source.indexOf(f.events[a].quote) - source.indexOf(f.events[b].quote));
  if (order.some((n, i) => n !== i)) edit('events.order', f.events.map((_, i) => i), order, '按原文出现顺序排列，不声称事件时间顺序');
  f.events = order.map(i => f.events[i]);
  if (f.events.length > 24) throw new Error('原文事件超出24条绘图预算，未删减条件。');
  return f;
}
