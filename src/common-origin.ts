/** Categorical provenance for a shared departure point; never infers a distance. */
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const normalize = (value: string) => value.normalize('NFKC').replace(/\s+/g, '');
export function hasSharedOriginEvidence(source: string, place: string, names: string[], quote: string): boolean {
  if (typeof quote !== 'string' || !quote.trim() || quote.length > 2000 || !source.includes(quote) ||
      typeof place !== 'string' || !place.trim() || place.length > 40 || names.length !== 2 || names[0] === names[1]) return false;
  const text = normalize(quote), point = normalize(place);
  if (!point || /[。；;！？!?\r\n]/.test(point)) return false;
  const n = names.map(name => escape(normalize(name)));
  const placeLiteral = escape(point);
  const negatedPoint = new RegExp(`(?:${n.join('|')})[^，,。；;！？!?]{0,20}(?:并不是|并非|不是|不|未)(?:从|由)${placeLiteral}`);
  if (negatedPoint.test(text) || /(?:并不是|并非|不是|不|未)(?:都|均)?(?:从|由)(?:同一|同一个|相同)/.test(text)) return false;
  // A shared campus name alone does not establish the same gate or point.
  const boundary = '(?=出发|启程|动身|起步|沿|向|往|朝|以|骑|步行|跑|走|追|先后|,|，|。|；|;)';
  const departing = (name: string, location: string) => new RegExp(`${name}[^，,。；;！？!?]{0,24}?(?:从|由)${location}${boundary}`);
  if (n.every(name => departing(name, placeLiteral).test(text))) return true;
  const pair = `(?:${n[0]}[、和与及]?${n[1]}|${n[1]}[、和与及]?${n[0]}|两人|二人|双方)`;
  const joint = new RegExp(`${pair}(?:均|都|各自|分别|先后|同时|一起|一同){0,4}(?:从|由)${placeLiteral}${boundary}`);
  if (text.includes(point) && joint.test(text)) return true;
  const shared = '(?:同一(?:个)?(?:地点|起点|出发点)|相同(?:的)?起点|共同起点)';
  const genericPlace = /^(?:同一(?:个)?(?:地点|起点|出发点)|共同起点)$/.test(point);
  if (genericPlace && new RegExp(`${pair}(?:均|都|各自|分别|先后|同时|一起|一同){0,4}(?:从|由)${shared}`).test(text)) return true;
  // Resolve an explicit reference to the other person's point, with an anchor
  // departure from the named place. An unmentioned place never becomes a fact.
  if (text.includes(point)) {
    for (let i = 0; i < 2; i++) {
      if (departing(n[i], placeLiteral).test(text) && departing(n[1-i], '(?:同一地点|同一起点|同一个起点|该起点|该出发点)').test(text)) return true;
      if (/(?:学校|小学|中学|大学)$/.test(point) && departing(n[i], placeLiteral).test(text) && departing(n[1-i], '(?:该校|同一学校)').test(text)) return true;
    }
  }
  return false;
}
