/** Deterministic classroom diagrams. This module never asks a model to draw. */
import { EngineError } from "./engine.ts";
import { chooseTechnique } from "./techniques.ts";

type Point = { x: number; y: number };
type Stage = { speed_kmh: number; duration_hour: number | null };
type Traveler = {
  name: string;
  start_km: number;
  direction: 1 | -1;
  departure_hour: number;
  stages: Stage[];
};
type PathProblem = {
  kind: "path";
  columns: number;
  rows: number;
  start: Point;
  end: Point;
  blocked: Point[];
  required: Point[];
  moves: string[];
};
type JourneyProblem = {
  kind: "journey";
  scenario: string;
  motion: "opposite" | "same";
  distance_km: number;
  origin?: { place: string; evidence: { quote: string } };
  travelers: Traveler[];
};
type ShuttleTraveler = { name: string; start: "left" | "right"; speed_kmh: number; departure_hour: number };
type ShuttleProblem = {
  kind: "journey";
  scenario: "shuttle";
  motion: "shuttle";
  length_km: number;
  travelers: ShuttleTraveler[];
  meeting_index: number;
};
type ShuttleClassicProblem = {
  kind: "journey";
  scenario: "shuttle_classic";
  motion: "shuttle";
  names: string[];
  first_meeting_from_left_km: number;
  second_meeting_from_right_km: number;
  two_turned_evidence: unknown;
};
type ShuttleLeg = {
  traveler_index: number;
  start_time: number | null;
  end_time: number | null;
  start_km: number;
  end_km: number;
  ended_by: "turn" | "meeting" | "departure";
};
type ShuttleMeeting = { index: number; time_hour: number; position_km: number };
type RenderProblem = PathProblem | JourneyProblem | ShuttleProblem | ShuttleClassicProblem;
type RenderResult = {
  sample_route?: Point[];
  meeting_time_hour?: number | null;
  meeting_position_km?: number | null;
  horizon_hour?: number;
  meetings?: ShuttleMeeting[];
  legs?: ShuttleLeg[];
  length_km?: number;
  first_meeting_position_km?: number;
  second_meeting_position_km?: number;
};

const C = {
  aqua: "#90e0ef",
  teal: "#4db6ac",
  pink: "#f8a5a5",
  lavender: "#c8bfe7",
  peach: "#ffcc99",
  ink: "#233e46",
  muted: "#62777c",
  line: "#d9e4e6",
};
const W = 1080;
const esc = (value: unknown): string => String(value)
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
const num = (value: number): string => String(Object.is(value, -0) ? 0 : value);
const px = (value: number): string => Number(value.toFixed(3)).toString();
const text = (x: number, y: number, value: unknown, size = 19, fill = C.ink, anchor = "start", weight = 400): string =>
  `<text x="${px(x)}" y="${px(y)}" font-size="${size}" fill="${fill}" text-anchor="${anchor}" font-weight="${weight}">${esc(value)}</text>`;
const line = (x1: number, y1: number, x2: number, y2: number, color = C.line, width = 2, extra = ""): string =>
  `<line x1="${px(x1)}" y1="${px(y1)}" x2="${px(x2)}" y2="${px(y2)}" stroke="${color}" stroke-width="${width}" stroke-linecap="round" ${extra}/>`;
const circle = (x: number, y: number, r: number, fill: string, extra = ""): string =>
  `<circle cx="${px(x)}" cy="${px(y)}" r="${r}" fill="${fill}" ${extra}/>`;

function wrap(body: string, height: number): string {
  const markers = [C.teal, C.aqua, C.pink, C.peach, C.lavender, C.ink].map((color, i) =>
    `<marker id="arrow-${i}" viewBox="0 0 12 12" refX="10" refY="6" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M1 1 11 6 1 11Z" fill="${color}"/></marker>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}" viewBox="0 0 ${W} ${height}" role="img" aria-label="数学教学示意图"><defs>${markers}</defs><rect width="${W}" height="${height}" rx="20" fill="#fff"/><g font-family="Microsoft YaHei,PingFang SC,Noto Sans SC,Arial,sans-serif">${body}</g></svg>`;
}

/** Only follow the unknown component needed by a bound diagram input. Known
 * neighbours are leaves: a shared constant must not pull unrelated facts in. */
function relatedConditionQuotes(context: unknown): string[] {
  if (!context || typeof context !== "object") return [];
  const raw = (context as { relations?: unknown }).relations;
  if (!raw || typeof raw !== "object") return [];
  const graph = raw as { variables?: unknown; bindings?: unknown; constraints?: unknown };
  if (!Array.isArray(graph.variables) || !Array.isArray(graph.bindings) || !Array.isArray(graph.constraints)) return [];
  const constraints = graph.constraints;
  const unknown = new Set<string>();
  for (const value of graph.variables) {
    if (value && typeof value === "object" && typeof value.id === "string" && value.known === null) unknown.add(value.id);
  }
  const relevant = new Set<string>();
  for (const value of graph.bindings) {
    if (!value || typeof value !== "object" || typeof value.target !== "string") continue;
    const id = value.variableId ?? value.variable ?? value.variable_id;
    if (typeof id === "string" && unknown.has(id)) relevant.add(id);
  }
  const selected = new Set<number>();
  let changed = true;
  while (changed) {
    changed = false;
    constraints.forEach((value, index) => {
      if (selected.has(index) || !value || typeof value !== "object") return;
      if (!["ratio", "difference", "sum", "product", "equal"].includes(value.type) || typeof value.output !== "string" || !Array.isArray(value.inputs)) return;
      const ids = [value.output, ...value.inputs.filter((item: unknown) => typeof item === "string")];
      if (!ids.some(id => relevant.has(id))) return;
      if (!value.evidence || typeof value.evidence.quote !== "string" || !value.evidence.quote.trim()) return;
      selected.add(index);
      for (const id of ids) if (unknown.has(id) && !relevant.has(id)) { relevant.add(id); changed = true; }
    });
  }
  const quotes = [...selected].sort((a, b) => a - b).map(index => constraints[index].evidence.quote.trim());
  return [...new Set<string>(quotes)];
}

/** Wrap every source character, rather than cutting a long condition short. */
function conditionLines(value: string, width = 54): string[] {
  const lines: string[] = [];
  let current = "";
  let units = 0;
  for (const char of value.replace(/\r\n?/g, "\n")) {
    if (char === "\n") { lines.push(current); current = ""; units = 0; continue; }
    const charWidth = /[\u0000-\u00ff]/.test(char) ? 0.55 : 1;
    if (current && units + charWidth > width) { lines.push(current); current = ""; units = 0; }
    current += char;
    units += charWidth;
  }
  if (current) lines.push(current);
  return lines;
}

function wrapWithConditions(body: string, height: number, context: unknown, maxHeight = Infinity): string {
  const quotes = relatedConditionQuotes(context);
  if (!quotes.length) {
    if (height > maxHeight) throw new EngineError("RENDER_LIMIT", "往返程数过多，暂不能清晰展示该过程；请缩小展示范围。", "render");
    return wrap(body, height);
  }
  const paragraphs = quotes.map(quote => conditionLines(quote));
  const stripHeight = paragraphs.reduce((sum, rows) => sum + rows.length * 27, 0) + (paragraphs.length - 1) * 10 + 30;
  if (height + stripHeight + 30 > maxHeight) throw new EngineError("RENDER_LIMIT", "往返过程与条件过长，暂不能清晰展示；请缩小展示范围。", "render");
  body += `<rect x="52" y="${height}" width="976" height="${stripHeight}" rx="10" fill="#f1f9f7" stroke="#deeeea"/>`;
  body += `<rect x="52" y="${height + 14}" width="4" height="${stripHeight - 28}" rx="2" fill="${C.teal}"/>`;
  let baseline = height + 29;
  for (const rows of paragraphs) {
    for (const row of rows) { body += text(72, baseline, row, 17, C.ink); baseline += 27; }
    baseline += 10;
  }
  return wrap(body, height + stripHeight + 30);
}

function drawPath(problem: PathProblem, result: RenderResult, context: unknown): string {
  const hidden = unknownTargets(context);
  const label = (target: string, value: number): string => hidden.has(normalTarget(target)) ? "？" : num(value);
  const step = Math.min(64, 820 / problem.columns, 680 / problem.rows);
  const gridWidth = step * problem.columns;
  const gridHeight = step * problem.rows;
  const left = (W - gridWidth) / 2;
  const top = 118;
  const bottom = top + gridHeight;
  const height = Math.max(390, bottom + 132);
  const x = (point: Point) => left + point.x * step;
  const y = (point: Point) => bottom - point.y * step;
  let body = text(52, 48, "示意图", 25, C.ink, "start", 650);
  body += text(52, 83, `起点 (${label("start.x", problem.start.x)}, ${label("start.y", problem.start.y)})　终点 (${label("end.x", problem.end.x)}, ${label("end.y", problem.end.y)})`, 18, C.muted);
  body += text(1028, 48, "仅向右、向上", 18, C.muted, "end");
  for (let column = 0; column <= problem.columns; column++) {
    const gx = left + column * step;
    body += line(gx, top, gx, bottom, C.line, 1.5);
    body += text(gx, bottom + 28, column === problem.columns ? label("columns", column) : column, 15, C.muted, "middle");
  }
  for (let row = 0; row <= problem.rows; row++) {
    const gy = bottom - row * step;
    body += line(left, gy, left + gridWidth, gy, C.line, 1.5);
    body += text(left - 20, gy + 5, row === problem.rows ? label("rows", row) : row, 15, C.muted, "end");
  }
  const route = result.sample_route ?? [];
  if (route.length > 1) {
    body += `<polyline points="${route.map((point) => `${px(x(point))},${px(y(point))}`).join(" ")}" fill="none" stroke="${C.teal}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>`;
    for (let index = 1; index < route.length; index++) {
      const a = route[index - 1];
      const b = route[index];
      const mx = (x(a) + x(b)) / 2;
      const my = (y(a) + y(b)) / 2;
      const d = Math.min(9, step / 5);
      body += a.x !== b.x
        ? `<path d="M${px(mx - d / 2)} ${px(my - d / 2)} ${px(mx + d / 2)} ${px(my)} ${px(mx - d / 2)} ${px(my + d / 2)}" fill="none" stroke="#236b63" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`
        : `<path d="M${px(mx - d / 2)} ${px(my + d / 2)} ${px(mx)} ${px(my - d / 2)} ${px(mx + d / 2)} ${px(my + d / 2)}" fill="none" stroke="#236b63" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`;
    }
  }
  for (const point of problem.blocked) {
    const bx = x(point); const by = y(point);
    body += circle(bx, by, 10, C.pink, 'stroke="#fff" stroke-width="2"');
    body += line(bx - 3.5, by - 3.5, bx + 3.5, by + 3.5, "#89494b", 2);
    body += line(bx - 3.5, by + 3.5, bx + 3.5, by - 3.5, "#89494b", 2);
  }
  for (const point of problem.required) {
    const rx = x(point); const ry = y(point);
    body += `<path d="M${px(rx)} ${px(ry - 11)} ${px(rx + 11)} ${px(ry)} ${px(rx)} ${px(ry + 11)} ${px(rx - 11)} ${px(ry)}Z" fill="${C.lavender}" stroke="#695a8f" stroke-width="1.5"/>`;
  }
  body += circle(x(problem.start), y(problem.start), 14, C.aqua, 'stroke="#fff" stroke-width="2.5"');
  body += text(x(problem.start), y(problem.start) + 5, "起", 15, C.ink, "middle", 600);
  body += circle(x(problem.end), y(problem.end), 14, C.peach, 'stroke="#fff" stroke-width="2.5"');
  body += text(x(problem.end), y(problem.end) + 5, "终", 15, C.ink, "middle", 600);
  const ly = height - 45;
  body += circle(142, ly - 6, 9, C.pink);
  body += line(139, ly - 9, 145, ly - 3, "#89494b", 1.8);
  body += line(139, ly - 3, 145, ly - 9, "#89494b", 1.8);
  body += text(163, ly, "障碍点", 17, C.muted);
  body += `<path d="M370 ${ly - 16} 380 ${ly - 6} 370 ${ly + 4} 360 ${ly - 6}Z" fill="${C.lavender}" stroke="#695a8f" stroke-width="1.2"/>`;
  body += text(392, ly, "必经点", 17, C.muted);
  if (route.length > 1) {
    body += line(625, ly - 6, 663, ly - 6, C.teal, 5);
    body += text(676, ly, "示例路线", 17, C.muted);
  }
  return wrapWithConditions(body, height, context);
}

function positionAt(person: Traveler, hour: number): number {
  let remaining = Math.max(0, hour - person.departure_hour);
  let distance = 0;
  for (const stage of person.stages) {
    const used = stage.duration_hour === null ? remaining : Math.min(remaining, stage.duration_hour);
    distance += stage.speed_kmh * used;
    remaining -= used;
    if (remaining <= 0 || stage.duration_hour === null) break;
  }
  return person.start_km + person.direction * distance;
}

function normalTarget(target: string): string {
  return target.replace(/\[(\d+)\]/g, ".$1").replace(/^problem\./, "").replace(/^\//, "").replace(/\//g, ".");
}

/** Read unknown bindings conservatively; a malformed optional context changes no geometry. */
function unknownTargets(context: unknown): Set<string> {
  const targets = new Set<string>();
  if (!context || typeof context !== "object") return targets;
  const relations = (context as { relations?: unknown }).relations;
  if (!relations || typeof relations !== "object") return targets;
  const data = relations as { variables?: unknown; bindings?: unknown };
  if (!Array.isArray(data.variables) || !Array.isArray(data.bindings)) return targets;
  const unknownIds = new Set<string>();
  for (const variable of data.variables) {
    if (variable && typeof variable === "object") {
      const item = variable as { id?: unknown; name?: unknown; known?: unknown };
      if (item.known === null) {
        if (typeof item.id === "string") unknownIds.add(item.id);
        if (typeof item.name === "string") unknownIds.add(item.name);
      }
    }
  }
  for (const binding of data.bindings) {
    if (!binding || typeof binding !== "object") continue;
    const item = binding as { target?: unknown; variable?: unknown; variable_id?: unknown; variableId?: unknown };
    const variable = typeof item.variableId === "string" ? item.variableId : typeof item.variable === "string" ? item.variable : item.variable_id;
    if (typeof item.target === "string" && typeof variable === "string" && unknownIds.has(variable)) targets.add(normalTarget(item.target));
  }
  return targets;
}

type JourneyRow = {
  person: number;
  name: string;
  phase: string;
  from: number;
  to: number;
  caption: string;
  kind: "motion" | "waiting" | "stop";
  endedBy?: "turn" | "meeting" | "departure" | "stage";
  meetingIndex?: number;
  trip?: number;
  event?: number;
};
type Alignment = { key: string; position: number; label: string; kind: "meeting" | "stage" };
type GivenDimension = { from: number; to: number; label: string };

/** Each actual encounter occupies one horizontal row. Validated conditions
 * stay in the problem data; the diagram shows geometry and endpoint speeds. */
function stackedJourney(options: {
  title: string; length: number; lengthLabel: string; rows: JourneyRow[];
  alignments: Alignment[]; dimensions?: GivenDimension[]; notes?: string[];
  facts?: { person: number; name: string; fact: string }[];
  commonOrigin?: { place: string };
  endpointNames: [string, string]; endpointNoun?: "端" | "起点"; context: unknown;
}): string {
  const { rows, length, alignments, commonOrigin } = options;
  if (!Number.isFinite(length) || (commonOrigin ? length !== 0 : length <= 0) || !rows.length || rows.length > 200 ||
      rows.some(row => !Number.isFinite(row.from) || !Number.isFinite(row.to))) {
    throw new EngineError("RENDER_LIMIT", "行程分段过多或位置条件不明确，请缩小展示范围或补充题目。", "render");
  }
  const domainMin = Math.min(0, ...rows.flatMap(row => [row.from, row.to]));
  const domainMax = Math.max(length, ...rows.flatMap(row => [row.from, row.to]));
  if (domainMax <= domainMin) throw new EngineError("RENDER_CONDITIONS", "共同起点追及需要可确认的先行路程，请补充运动条件。", "render");
  const left = 240, right = 1000;
  const map = (position: number) => left + (position - domainMin) / (domainMax - domainMin) * (right - left);
  const dimensions = options.dimensions ?? [];
  const speeds = options.endpointNames.map((name, index) => {
    // Match the endpoint's traveler identity, not the model's array order.
    const fact = options.facts?.find(value => value.name === name);
    if (!fact) return null;
    const x = map(commonOrigin || index === 0 ? 0 : length);
    const available = commonOrigin || index === 0 ? 1028 - x : x - 52;
    const lines = conditionLines(commonOrigin ? `${name}：${fact.fact}` : fact.fact, Math.max(8, Math.min(42, Math.floor(available / 18))));
    const width = Math.max(...lines.map(value => [...value].reduce((sum, char) => sum + (/[\u0000-\u00ff]/.test(char) ? .55 : 1), 0))) * 18;
    return { ...fact, endpoint: commonOrigin || index === 0 ? "A" : "B", x, lines, width, height: lines.length * 24 };
  });
  const closeSpeeds = speeds[0] && speeds[1] && Math.abs(speeds[1].x - speeds[0].x) < speeds[0].width + speeds[1].width + 20;
  const refY = options.facts?.length ? (closeSpeeds ? 120 + speeds.reduce((sum, value) => sum + (value?.height ?? 0), 0) : 104 + Math.max(...speeds.map(value => value?.height ?? 0))) : 84;
  const ids = [...new Set(rows.map(row => row.event ?? 1))].sort((a, b) => a - b);
  if (ids.length > 8) throw new EngineError("RENDER_LIMIT", "相遇组过多，请缩小展示范围。", "render");
  const ordinal = ["", "第一", "第二", "第三", "第四", "第五", "第六", "第七", "第八"];
  const groups = ids.map(id => {
    const target = alignments.find(alignment => alignment.key === `meeting-${id}`);
    const paths = [0, 1].map(person => {
      const all = rows.filter(row => row.person === person && (row.event ?? 1) === id);
      if (!all.length) throw new EngineError("RENDER_CONDITIONS", "相遇组缺少一人的运动条件，请补充题目。", "render");
      const lastTurn = all.slice(0, -1).reduce((last, segment, index) => segment.endedBy === "turn" ? index : last, -1);
      const segments = all.slice(lastTurn + 1);
      const last = segments.at(-1)!;
      if (target && Math.abs(last.to - target.position) > Math.max(1, length) * 1e-8) {
        throw new EngineError("RENDER_CONDITIONS", "本次两人的相遇点未能对齐，请核对运动条件。", "render");
      }
      return { person, name: all[0].name, segments, reflected: lastTurn >= 0 };
    });
    return { id, target, paths };
  });
  let body = `<g data-reference-route="${commonOrigin ? 'shared-origin' : 'A-B'}" data-start-km="0" data-end-km="${num(commonOrigin ? domainMax : length)}">`;
  body += line(map(0), refY, map(commonOrigin ? domainMax : length), refY, C.ink, 2.6);
  if (!commonOrigin && domainMax > length) body += line(map(length), refY, map(domainMax), refY, C.muted, 1.5, 'stroke-dasharray="4 5" data-reference-extension="true"');
  if (domainMin < 0) body += line(map(domainMin), refY, map(0), refY, C.muted, 1.5, 'stroke-dasharray="4 5" data-reference-extension="true"');
  body += circle(map(0), refY, 4, C.ink, 'data-reference-endpoint="A"');
  if (!commonOrigin) body += circle(map(length), refY, 4, C.ink, 'data-reference-endpoint="B"');
  const noun = options.endpointNoun ?? "端";
  const endpointLabels = [`A · ${options.endpointNames[0]}${noun}`, `B · ${options.endpointNames[1]}${noun}`];
  const labelWidth = endpointLabels.reduce((sum, label) => sum + [...label].reduce((width, char) => width + (/[\u0000-\u00ff]/.test(char) ? .55 : 1) * 18, 0), 24);
  const closeEndpoints = !commonOrigin && Math.abs(map(length) - map(0)) < labelWidth;
  const originLabel = commonOrigin ? `A · ${commonOrigin.place}（共同起点）` : endpointLabels[0];
  const originLabelUnits = [...originLabel].reduce((sum, char) => sum + (/[\u0000-\u00ff]/.test(char) ? .55 : 1), 0);
  body += text(map(0), refY - 17, originLabel, commonOrigin ? Math.min(18, (1028 - map(0)) / originLabelUnits) : 18, C.ink, "start", 600);
  if (!commonOrigin) body += text(map(length), refY + (closeEndpoints ? 29 : -17), endpointLabels[1], 18, C.ink, "end", 600);
  if (options.lengthLabel) body += text((map(0) + map(length)) / 2, 36, options.lengthLabel, 20, C.ink, "middle", 500);
  speeds.forEach((speed, index) => {
    if (!speed) return;
    const bottom = refY - 50 - (closeSpeeds && index === 1 ? (speeds[0]?.height ?? 0) + 10 : 0);
    body += `<g data-endpoint-speed="${speed.endpoint}" data-traveler="${speed.person}">`;
    speed.lines.forEach((value, lineIndex) => {
      body += text(speed.x, bottom - (speed.lines.length - 1 - lineIndex) * 24, value, 18,
        speed.person === 0 ? C.teal : C.pink, commonOrigin || index === 0 ? "start" : "end", 500);
    });
    body += '</g>';
  });
  // Given split distances are marked by short ticks on the first (A-B) line,
  // instead of drawing extra horizontal dimension lines below it.
  const routeStart = map(0), routeEnd = map(commonOrigin ? domainMax : length);
  const ticks = new Set<number>();
  for (const dimension of dimensions) {
    for (const x of [map(dimension.from), map(dimension.to)]) {
      if (Math.abs(x - routeStart) > .01 && Math.abs(x - routeEnd) > .01) ticks.add(x);
    }
  }
  for (const x of ticks) body += line(x, refY - 9, x, refY + 9, C.ink, 2, 'data-given-tick="true"');
  body += '</g>';
  let cursor = refY + (closeEndpoints ? 61 : 33);
  // All given-distance labels share a single row directly under the first line.
  if (dimensions.length) {
    const labelY = cursor + 23;
    dimensions.forEach(dimension => {
      const a = map(dimension.from), b = map(dimension.to);
      body += `<g data-given-dimension="true" data-from-km="${num(dimension.from)}" data-to-km="${num(dimension.to)}">`;
      body += text((a + b) / 2, labelY, dimension.label, 18, C.ink, "middle") + '</g>';
    });
    cursor += 45;
  }
  cursor += 28;
  let segmentNumber = 0;
  for (const group of groups) {
    const y = cursor + 31;
    const groupLabel = group.target ? `${ordinal[group.id] ?? `第${group.id}`}次相遇` : "运动情况";
    body += `<g data-journey-row="${group.id}" data-meeting-group="${group.id}" data-event-y="${px(y)}"${group.target ? ` data-meeting-position-km="${num(group.target.position)}"` : ''}>`;
    body += text(52, y + 6, groupLabel, 20, C.ink, "start", 600);
    const starts = group.paths.map(path => path.segments[0].from);
    const ends = group.paths.map(path => path.segments.at(-1)!.to);
    const sameDirection = Math.sign(ends[0] - starts[0]) === Math.sign(ends[1] - starts[1]);
    const closeNames = Math.abs(map(starts[0]) - map(starts[1])) < 120;
    for (const path of group.paths) {
      const color = path.person === 0 ? C.teal : C.pink;
      const fromX = map(path.segments[0].from);
      const direction = Math.sign(path.segments.at(-1)!.to - path.segments[0].from);
      const anchor = direction < 0 ? "end" : "start";
      const labelY = y + (closeNames && path.person === 1 ? 29 : -14);
      const units = [...path.name].reduce((sum, char) => sum + (/[\u0000-\u00ff]/.test(char) ? .55 : 1), 0);
      body += `<g data-traveler-path="${path.person}" data-group="${group.id}" data-reflected="${path.reflected}">`;
      body += text(fromX, labelY, path.name, Math.min(18, 120 / Math.max(1, units)), color, anchor, 600);
      for (const segment of path.segments) {
        const from = map(segment.from), to = map(segment.to);
        body += `<g data-journey-segment="${segmentNumber++}" data-group="${group.id}" data-traveler="${path.person}" data-row-kind="${segment.kind}" data-from-km="${num(segment.from)}" data-to-km="${num(segment.to)}" data-ended-by="${segment.endedBy ?? ''}" data-phase="${esc(segment.phase)}"${segment.trip ? ` data-trip="${segment.trip}"` : ''}>`;
        if (segment.kind === "motion" && Math.abs(to - from) > .01) {
          // Concentric color strokes distinguish a genuine same-direction catch
          // while keeping both arrows on exactly the same event baseline.
          const width = sameDirection ? (path.person === 0 ? 6 : 2.8) : 3.8;
          body += line(from, y, to, y, color, width,
            `marker-end="url(#arrow-${path.person === 0 ? 0 : 2})" data-motion-arrow="true"`);
        } else {
          body += circle(from, y, 4.5, "#fff", `stroke="${color}" stroke-width="1.7"`);
        }
        body += circle(from, y, 3, "#fff", `stroke="${color}" stroke-width="1.2"`);
        if (segment.endedBy === "stage") {
          body += circle(to, y, 4, C.peach, `stroke="${C.ink}" stroke-width="1"`);
        }
        body += '</g>';
      }
      body += '</g>';
    }
    if (group.target) {
      body += circle(map(group.target.position), y, 5, C.lavender,
        `stroke="${C.ink}" stroke-width="1.2" data-meeting-index="${group.id}" data-position-km="${num(group.target.position)}"`);
    }
    body += '</g>';
    cursor += 102;
  }
  const height = Math.ceil(cursor + 12);
  if (height > 11000) throw new EngineError("RENDER_LIMIT", "往返过程过长，请缩小展示范围。", "render");
  return wrap(body, height).replace('<svg ', '<svg data-layout="journey_rows" data-journey-style="single-line-events-v1" ');
}

function linearStage(person: Traveler, at: number): { stage: Stage | null; index: number; start: number; end: number } {
  let cursor = person.departure_hour;
  for (let index = 0; index < person.stages.length; index++) {
    const stage = person.stages[index];
    const end = stage.duration_hour === null ? Infinity : cursor + stage.duration_hour;
    if (at < end) return { stage, index, start: cursor, end };
    cursor = end;
  }
  return { stage: null, index: person.stages.length, start: cursor, end: Infinity };
}

function drawLinearJourney(problem: JourneyProblem, result: RenderResult, context: unknown, title: string): string {
  const hidden = unknownTargets(context);
  const label = (target: string, value: number): string => hidden.has(normalTarget(target)) ? "？" : num(value);
  const people = problem.travelers;
  const time = result.meeting_time_hour, meeting = result.meeting_position_km;
  const hasMeeting = typeof time === "number" && time >= 0 && Number.isFinite(time) && typeof meeting === "number" && Number.isFinite(meeting);
  if (hasMeeting && people.some(person => Math.abs(positionAt(person, time) - meeting) > Math.max(1, problem.distance_km, Math.abs(meeting)) * 1e-8)) {
    throw new EngineError("RENDER_CONDITIONS", "相遇位置与题目运动条件不一致，请补充条件后重试。", "render");
  }
  const horizon = hasMeeting ? time : Math.max(1, result.horizon_hour ?? 1);
  const events = new Set<number>([0, horizon]);
  people.forEach(person => {
    if (person.departure_hour > 0 && person.departure_hour < horizon) events.add(person.departure_hour);
    let cursor = person.departure_hour;
    for (const stage of person.stages) {
      if (stage.duration_hour === null) break;
      cursor += stage.duration_hour;
      if (cursor > 0 && cursor < horizon) events.add(cursor);
    }
  });
  const times = [...events].sort((a, b) => a - b), rows: JourneyRow[] = [];
  const alignments: Alignment[] = hasMeeting ? [{ key: "meeting-1", position: meeting, label: "相遇", kind: "meeting" }] : [];
  const notes: string[] = [];
  const lastDeparture = Math.max(...people.map(person => person.departure_hour));
  people.forEach((person, index) => {
    if (person.departure_hour > 0) {
      const unknown = people.some((_, i) => hidden.has(`travelers.${i}.departure_hour`));
      notes.push(`${person.name}晚出发 ${unknown ? "？" : num(person.departure_hour)} 小时`);
    }
  });
  notes.push(`${lastDeparture === 0 ? "同时出发　" : ""}${problem.motion === "same" ? "追及" : "相遇"}用时 ？`);
  for (let interval = 0; interval + 1 < times.length; interval++) {
    const start = times[interval], end = times[interval + 1];
    if (end <= start) continue;
    people.forEach((person, personIndex) => {
      const from = positionAt(person, start), to = positionAt(person, end);
      if (start < person.departure_hour) {
        rows.push({ person: personIndex, name: person.name, phase: "等待出发", from, to, caption: "", kind: "waiting", endedBy: end === person.departure_hour ? "departure" : undefined });
        return;
      }
      const state = linearStage(person, start);
      if (!state.stage) {
        rows.push({ person: personIndex, name: person.name, phase: "已停止", from, to, caption: "", kind: "stop" });
        return;
      }
      const stage = state.stage;
      const speed = `${label(`travelers.${personIndex}.stages.${state.index}.speed_kmh`, stage.speed_kmh)} 千米/小时`;
      const coversGivenStage = Number.isFinite(state.end) && Math.abs(start - state.start) < 1e-9 && Math.abs(end - state.end) < 1e-9;
      const duration = coversGivenStage ? ` · ${label(`travelers.${personIndex}.stages.${state.index}.duration_hour`, stage.duration_hour!)} 小时` : "";
      const multi = person.stages.length > 1;
      const phase = multi ? `阶段${state.index + 1}` : lastDeparture > 0 ? (start < lastDeparture ? "先行一段" : "共同运动") : "行进";
      const endsMeeting = hasMeeting && end === horizon;
      const changesStage = !endsMeeting && Number.isFinite(state.end) && Math.abs(end - state.end) < 1e-9;
      rows.push({ person: personIndex, name: person.name, phase, from, to, caption: speed + duration,
        kind: stage.speed_kmh === 0 ? "stop" : "motion", endedBy: endsMeeting ? "meeting" : changesStage ? "stage" : undefined });
      if (changesStage && state.index + 1 < person.stages.length) {
        alignments.push({ key: `stage-${personIndex}-${state.index}`, position: to, label: `${person.name}变速处`, kind: "stage" });
      }
    });
  }
  // Only original speed sequences appear above the traveler's initial endpoint.
  // A different departure can split an arrow, never duplicate a given speed.
  const facts = people.map((person, personIndex) => ({ person: personIndex, name: person.name,
    fact: person.stages.map((stage, index) => label(`travelers.${personIndex}.stages.${index}.speed_kmh`, stage.speed_kmh)).join(" → ") + " 千米/小时" }));
  if (!hasMeeting) rows.forEach(row => { row.event = 0; });
  return stackedJourney({ title, length: problem.distance_km,
    lengthLabel: problem.scenario === 'same_origin_chase' ? '' : `初始相距 ${label("distance_km", problem.distance_km)} 千米`, rows, alignments, notes, facts,
    commonOrigin: problem.scenario === 'same_origin_chase' ? problem.origin : undefined,
    endpointNames: [people[0].name, people[1].name], endpointNoun: "起点", context });
}

function drawJourney(problem: JourneyProblem, result: RenderResult, context: unknown): string {
  return drawLinearJourney(problem, result, context, "分段行程");
}
function drawMeetingSum(problem: JourneyProblem, result: RenderResult, context: unknown): string {
  return drawLinearJourney(problem, result, context, "相向行程");
}
function drawChaseGap(problem: JourneyProblem, result: RenderResult, context: unknown): string {
  return drawLinearJourney(problem, result, context, "同向行程");
}
function drawHeadstart(problem: JourneyProblem, result: RenderResult, context: unknown): string {
  return drawLinearJourney(problem, result, context, "先后出发");
}

function drawClassicShuttle(problem: ShuttleClassicProblem, result: RenderResult, context: unknown): string {
  const length = result.length_km, first = problem.first_meeting_from_left_km;
  const secondDistance = problem.second_meeting_from_right_km;
  const second = result.second_meeting_position_km;
  if (typeof length !== "number" || !Number.isFinite(length) || length <= 0 || typeof second !== "number" ||
      Math.abs(3 * first - length - secondDistance) > Math.max(1, length) * 1e-9 ||
      Math.abs(second - (length - secondDistance)) > Math.max(1, length) * 1e-9) {
    throw new EngineError("RENDER_CONDITIONS", "两次相遇的空间条件未通过校验，请补充完整题目。", "render");
  }
  const hidden = unknownTargets(context);
  const label = (target: string, value: number) => hidden.has(normalTarget(target)) ? "？" : num(value);
  const [a, b] = problem.names;
  const rows: JourneyRow[] = [
    { person: 0, name: a, phase: "去程·首次相遇前", from: 0, to: first, caption: "", kind: "motion", endedBy: "meeting", meetingIndex: 1, trip: 1, event: 1 },
    { person: 1, name: b, phase: "去程·首次相遇前", from: length, to: first, caption: "", kind: "motion", endedBy: "meeting", meetingIndex: 1, trip: 1, event: 1 },
    { person: 0, name: a, phase: "去程·继续到B", from: first, to: length, caption: "", kind: "motion", endedBy: "turn", trip: 1, event: 2 },
    { person: 1, name: b, phase: "去程·继续到A", from: first, to: 0, caption: "", kind: "motion", endedBy: "turn", trip: 1, event: 2 },
    { person: 0, name: a, phase: "返程·第二次相遇前", from: length, to: second, caption: "", kind: "motion", endedBy: "meeting", meetingIndex: 2, trip: 2, event: 2 },
    { person: 1, name: b, phase: "返程·第二次相遇前", from: 0, to: second, caption: "", kind: "motion", endedBy: "meeting", meetingIndex: 2, trip: 2, event: 2 },
  ];
  return stackedJourney({ title: "往返行程", length, lengthLabel: "两地相距 ？ 千米", rows, context,
    endpointNames: [a, b], notes: ["同时出发", "端点立即原速折返 · 不停留"],
    alignments: [{ key: "meeting-1", position: first, label: "第1次相遇", kind: "meeting" },
      { key: "meeting-2", position: second, label: "第2次相遇", kind: "meeting" }],
    dimensions: [{ from: 0, to: first, label: `${label("first_meeting_from_left_km", first)} 千米` },
      { from: second, to: length, label: `${label("second_meeting_from_right_km", secondDistance)} 千米` }] });
}

type MotionLeg = Omit<ShuttleLeg, "start_time" | "end_time"> & { start_time: number; end_time: number };
function drawShuttle(problem: ShuttleProblem, result: RenderResult, context: unknown): string {
  const hidden = unknownTargets(context);
  const label = (target: string, value: number) => hidden.has(normalTarget(target)) ? "？" : num(value);
  const rows: (JourneyRow & { start: number })[] = [];
  const meetings = (result.meetings ?? []).filter(meeting => Number.isFinite(meeting.time_hour) && Number.isFinite(meeting.position_km));
  const notes: string[] = [];
  problem.travelers.forEach((person, personIndex) => {
    const late = person.departure_hour - Math.min(...problem.travelers.map(p => p.departure_hour));
    if (late > 0) notes.push(`${person.name}晚出发 ${problem.travelers.some((_, i) => hidden.has(`travelers.${i}.departure_hour`)) ? "？" : num(late)} 小时`);
    const legs = (result.legs ?? []).filter((leg): leg is MotionLeg => leg.traveler_index === personIndex && typeof leg.start_time === "number" && typeof leg.end_time === "number" && [leg.start_time, leg.end_time, leg.start_km, leg.end_km].every(Number.isFinite) && leg.end_time > leg.start_time).sort((a, b) => a.start_time - b.start_time);
    if (legs.filter(leg => leg.ended_by === "turn").length >= 40 || legs.length > 80) throw new EngineError("RENDER_LIMIT", "往返程数过多，暂不能清晰展示该过程；请缩小展示范围。", "render");
    let trip = 1;
    for (const leg of legs) {
      const stationary = Math.abs(leg.end_km - leg.start_km) <= Math.max(1, problem.length_km) * 1e-11;
      const meeting = meetings.find(m => Math.abs(m.time_hour - leg.end_time) <= Math.max(1, m.time_hour) * 1e-9 && Math.abs(m.position_km - leg.end_km) <= Math.max(1, problem.length_km) * 1e-9);
      rows.push({ person: personIndex, name: person.name, phase: stationary ? "等待出发" : `第${trip}程 · ${trip % 2 ? "去程" : "返程"}`,
        from: leg.start_km, to: leg.end_km, caption: stationary ? "" : `${label(`travelers.${personIndex}.speed_kmh`, person.speed_kmh)} 千米/小时`,
        kind: stationary ? "waiting" : "motion", endedBy: leg.ended_by, meetingIndex: meeting?.index, trip: stationary ? undefined : trip, event: meetings.find(m => m.time_hour >= leg.end_time - Math.max(1, m.time_hour) * 1e-9)?.index, start: leg.start_time });
      if (leg.ended_by === "turn") trip++;
    }
  });
  rows.sort((a, b) => a.start - b.start || a.person - b.person);
  notes.push("端点立即原速折返 · 不停留");
  notes.push(`${Math.max(...problem.travelers.map(person => person.departure_hour)) === 0 ? "同时出发　" : ""}第${problem.meeting_index}次相遇用时 ？`);
  return stackedJourney({ title: "往返行程", length: problem.length_km,
    lengthLabel: `两地相距 ${label("length_km", problem.length_km)} 千米`, rows, notes,
    facts: problem.travelers.map((person, personIndex) => ({ person: personIndex, name: person.name,
      fact: `${label(`travelers.${personIndex}.speed_kmh`, person.speed_kmh)} 千米/小时` })),
    endpointNames: [problem.travelers.find(person => person.start === "left")!.name, problem.travelers.find(person => person.start === "right")!.name], context,
    alignments: meetings.map(meeting => ({ key: `meeting-${meeting.index}`, position: meeting.position_km, label: `第${meeting.index}次相遇`, kind: "meeting" as const })) });
}

/** Context masks solved unknowns and preserves their original relation facts. */
export function renderSvg(problem: RenderProblem, result: RenderResult, context?: unknown): string {
  let plan;
  try { plan = chooseTechnique(problem, result, context); }
  catch (error) { throw new EngineError("UNSUPPORTED_TECHNIQUE", error instanceof Error ? error.message : "题目尚无可靠的图示模板，请补充条件。"); }
  let svg: string;
  switch (plan.id) {
    case "path_grid": svg = drawPath(problem as PathProblem, result, context); break;
    case "shuttle_unfold": svg = drawClassicShuttle(problem as ShuttleClassicProblem, result, context); break;
    case "shuttle_legs": svg = drawShuttle(problem as ShuttleProblem, result, context); break;
    case "meeting_sum": svg = drawMeetingSum(problem as JourneyProblem, result, context); break;
    case "chase_gap": svg = drawChaseGap(problem as JourneyProblem, result, context); break;
    case "headstart": svg = drawHeadstart(problem as JourneyProblem, result, context); break;
    case "staged_motion": svg = drawJourney(problem as JourneyProblem, result, context); break;
  }
  return svg.replace("<svg ", `<svg data-technique="${esc(plan.id)}" data-template-version="${plan.templateVersion}" `);
}
