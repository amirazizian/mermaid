/**
 * Runs in the page: measures the diagram drawn in #c and returns its layout defects.
 *
 * `flowEnds`, when given, names the shapes each flow is declared between (by the flow's index, as
 * DOM ids less the svg's own), so a flow that starts or ends near a shape it has nothing to do
 * with is not taken to belong to it. Without it, a flow's ends are the shapes near its tips.
 *
 * Every issue carries `flows` (indexes) and `shapes` (DOM ids) it is about, next to its text.
 */
export function measure(flowEnds) {
  const svg = document.querySelector('#c svg');
  const box = (r) => ({ l: r.left, t: r.top, r: r.right, b: r.bottom });
  const area = (a) => Math.max(0, a.r - a.l) * Math.max(0, a.b - a.t);
  const inter = (a, b) => ({
    l: Math.max(a.l, b.l),
    t: Math.max(a.t, b.t),
    r: Math.min(a.r, b.r),
    b: Math.min(a.b, b.b),
  });
  const shrink = (a, d) => ({ l: a.l + d, t: a.t + d, r: a.r - d, b: a.b - d });
  const overlap = (a, b, min = 2) => {
    const i = inter(a, b);
    return i.r - i.l > min && i.b - i.t > min;
  };
  const idOf = (el) => el.getAttribute('id')?.replace(/^[^-]+-/, '') ?? '?';

  // Shapes: the drawn body of every node (not its caption).
  const BODY =
    'circle.bpmn-event-ring, rect.bpmn-activity-rect, polygon.bpmn-gateway-diamond, .bpmn-data-page, .bpmn-store-body, .bpmn-store-rings, .bpmn-annotation-bracket, .bpmn-frame-outline';
  const shapes = [];
  for (const node of svg.querySelectorAll('g.node')) {
    const marks = [...node.querySelectorAll(BODY)].filter((m) => m.closest('g.node') === node);
    if (!marks.length) {
      continue;
    }
    const rects = marks.map((m) => box(m.getBoundingClientRect()));
    const b = {
      l: Math.min(...rects.map((r) => r.l)),
      t: Math.min(...rects.map((r) => r.t)),
      r: Math.max(...rects.map((r) => r.r)),
      b: Math.max(...rects.map((r) => r.b)),
    };
    const frame = node.classList.contains('bpmn-subprocess-frame');
    const boundary = node.classList.contains('bpmn-event-boundary');
    // A flat-sided shape (an activity or a frame), and how near its corner a line may not meet
    // it: the radius of its rounded corners and a few px.
    const flatMark = marks.find((m) => m.matches('rect.bpmn-activity-rect, .bpmn-frame-outline'));
    // In screen px, as the boxes are: a wide diagram is drawn scaled down.
    const scale = flatMark?.getScreenCTM()?.a ?? 1;
    const corner = flatMark
      ? (Math.max(Number(flatMark.getAttribute('rx')) || 0, 10) + 4) * scale
      : undefined;
    const outline = marks.some((m) => m.matches('polygon.bpmn-gateway-diamond'))
      ? 'diamond'
      : marks.some((m) => m.matches('circle.bpmn-event-ring'))
        ? 'circle'
        : 'box';
    shapes.push({ id: idOf(node), box: b, node, frame, boundary, corner, outline });
  }
  // Texts: captions, flow labels, cluster titles, frame titles.
  const texts = [];
  const textBox = (el) => {
    const inner = el.querySelector('foreignObject div span, foreignObject div, text') ?? el;
    const r = inner.getBoundingClientRect();
    return r.width > 1 && r.height > 1 ? box(r) : undefined;
  };
  for (const node of svg.querySelectorAll('g.node')) {
    const label = node.querySelector(':scope > g.label, :scope > g.bpmn-frame-title');
    const b = label?.textContent.trim() ? textBox(label) : undefined;
    if (b) {
      texts.push({ kind: 'caption', owner: idOf(node), box: b, node });
    }
  }
  for (const label of svg.querySelectorAll('g.edgeLabel')) {
    const b = label.textContent.trim() ? textBox(label) : undefined;
    if (b) {
      const m = /(bpmn-edge-\d+)$/.exec(label.id ?? '');
      texts.push({ kind: 'flowLabel', owner: m ? m[1] : '?', box: b });
    }
  }
  for (const label of svg.querySelectorAll(
    'g.cluster g.cluster-label, .bpmn-spanning-group text'
  )) {
    const b = label.textContent.trim() ? textBox(label) : undefined;
    if (b) {
      texts.push({ kind: 'title', owner: label.textContent.trim(), box: b });
    }
  }
  // Flows, sampled along the drawn path.
  const flows = [];
  for (const path of svg.querySelectorAll('path[data-id^="bpmn-edge-"]')) {
    const len = path.getTotalLength();
    const ctm = path.getScreenCTM();
    if (!ctm || !(len > 0)) {
      continue;
    }
    const pts = [];
    const step = 2;
    for (let s = 0; s <= len; s += step) {
      const p = path.getPointAtLength(s).matrixTransform(ctm);
      pts.push({ x: p.x, y: p.y });
    }
    const end = path.getPointAtLength(len).matrixTransform(ctm);
    pts.push({ x: end.x, y: end.y });
    // A line with an arrowhead or a ring at an end is drawn short of its shape by the marker's
    // length, which the marker covers.
    const gapAt = (attribute) => {
      const marker = path.getAttribute(attribute) ?? '';
      return (
        (marker.includes('hollowCircle')
          ? 8
          : marker.includes('point') || marker.includes('openArrow')
            ? 4
            : 0) * ctm.a
      );
    };
    flows.push({
      id: path.getAttribute('data-id'),
      pts,
      len: len * ctm.a,
      gaps: [gapAt('marker-start'), gapAt('marker-end')],
    });
  }
  /** What an issue with a text is about: the flows given, and the text's own flow or shape. */
  const aboutText = (t, ...others) => ({
    flows: [...others, ...flows.filter((f) => t.kind === 'flowLabel' && f.id === t.owner)],
    shapes: shapes.filter((s) => t.kind === 'caption' && s.id === t.owner),
  });
  const shapeAt = (p) =>
    shapes.filter((s) => p.x >= s.box.l && p.x <= s.box.r && p.y >= s.box.t && p.y <= s.box.b);

  // Whether a point lies in the drawn outline of a shape, `inset` px in from it. A gateway is its
  // diamond and an event its circle: the corners of their boxes are free space.
  const within = (s, p, inset) => {
    const rx = (s.box.r - s.box.l) / 2 - inset;
    const ry = (s.box.b - s.box.t) / 2 - inset;
    if (rx <= 0 || ry <= 0) {
      return false;
    }
    const dx = Math.abs(p.x - (s.box.l + s.box.r) / 2) / rx;
    const dy = Math.abs(p.y - (s.box.t + s.box.b) / 2) / ry;
    return s.outline === 'diamond'
      ? dx + dy < 1
      : s.outline === 'circle'
        ? Math.hypot(dx, dy) < 1
        : dx < 1 && dy < 1;
  };
  // How far a point lies outside the drawn outline of a shape, along the outline's normal: a
  // diamond's sides, a circle, or a box. Negative inside.
  const outsideBy = (s, p) => {
    const rx = (s.box.r - s.box.l) / 2;
    const ry = (s.box.b - s.box.t) / 2;
    const dx = Math.abs(p.x - (s.box.l + s.box.r) / 2);
    const dy = Math.abs(p.y - (s.box.t + s.box.b) / 2);
    if (s.outline === 'diamond' && rx > 0 && ry > 0) {
      return ((dx / rx + dy / ry - 1) * rx * ry) / Math.hypot(rx, ry);
    }
    if (s.outline === 'circle') {
      return Math.hypot(dx, dy) - Math.min(rx, ry);
    }
    const ox = dx - rx;
    const oy = dy - ry;
    return ox > 0 || oy > 0 ? Math.hypot(Math.max(ox, 0), Math.max(oy, 0)) : Math.max(ox, oy);
  };
  // A flow's tip meets its shape when it lies on the drawn outline or inside it, within this.
  const TIP_REACH = 4;
  const indexOf = (f) => Number(f.id.slice('bpmn-edge-'.length));
  const declaredOf = (f) => flowEnds?.[indexOf(f)];

  const issues = [];
  const add = (kind, what, about = {}) =>
    issues.push({
      kind,
      what,
      flows: (about.flows ?? []).map(indexOf),
      shapes: (about.shapes ?? []).map((s) => s.id),
    });

  for (const f of flows) {
    const first = f.pts[0];
    const last = f.pts[f.pts.length - 1];
    // Ends: the shapes the flow starts and ends in (or touches), and frames that hold them.
    const near = (p) =>
      shapes.filter(
        (s) =>
          p.x >= s.box.l - 12 && p.x <= s.box.r + 12 && p.y >= s.box.t - 12 && p.y <= s.box.b + 12
      );
    const declared = declaredOf(f);
    const named = (ids) => shapes.filter((s) => ids.includes(s.id));
    const ends = declared
      ? new Set([...named(declared.from), ...named(declared.to)])
      : new Set([...near(first), ...near(last)]);
    if (declared) {
      // A flow drawn to a place other than its own shape reads as another flow.
      for (const [tip, ids, gap] of [
        [first, declared.from, f.gaps[0]],
        [last, declared.to, f.gaps[1]],
      ]) {
        const own = named(ids);
        if (own.length && !own.some((s) => outsideBy(s, tip) <= TIP_REACH + gap)) {
          add('endOff', `${f.id} does not meet ${own[0].id}`, { flows: [f], shapes: [own[0]] });
        }
      }
      // A flow under its own shape comes out on a side it does not seem to leave from.
      for (const s of ends) {
        if (!s.frame && f.pts.filter((p) => within(s, p, 5)).length > 4) {
          add('lineThroughOwnEnd', `${f.id} under ${s.id}`, { flows: [f], shapes: [s] });
        }
      }
    }
    // A frame contains its content: a flow inside a frame does not cross it.
    const inside = (s) =>
      s.frame &&
      [first, last].some((p) => p.x > s.box.l && p.x < s.box.r && p.y > s.box.t && p.y < s.box.b);
    const crossed = new Set();
    for (const p of f.pts) {
      for (const s of shapeAt(p)) {
        if (ends.has(s) || inside(s) || crossed.has(s)) {
          continue;
        }
        // A frame's own border band only; its inside belongs to its content.
        if (s.frame) {
          const inner = shrink(s.box, 4);
          if (p.x > inner.l && p.x < inner.r && p.y > inner.t && p.y < inner.b) {
            continue;
          }
        }
        if (within(s, p, 2)) {
          crossed.add(s);
          add('lineThroughShape', `${f.id} over ${s.id}`, { flows: [f], shapes: [s] });
        }
      }
    }
    const textHit = new Set();
    for (const p of f.pts) {
      for (const t of texts) {
        if (textHit.has(t)) {
          continue;
        }
        if (t.kind === 'flowLabel' && t.owner === f.id) {
          continue;
        }
        const c = shrink(t.box, 1);
        if (p.x > c.l && p.x < c.r && p.y > c.t && p.y < c.b) {
          textHit.add(t);
          add('lineThroughText', `${f.id} over ${t.kind} of ${t.owner}`, aboutText(t, f));
        }
      }
    }
    const straight = Math.hypot(last.x - first.x, last.y - first.y);
    if (f.len > 1.8 * straight && f.len - straight > 100) {
      add('detour', `${f.id} is ${Math.round(f.len)}px for ${Math.round(straight)}px`, {
        flows: [f],
      });
    }
    // Bends: direction changes in the sampled polyline.
    let bends = 0;
    let dir;
    for (let i = 1; i < f.pts.length; i++) {
      const dx = f.pts[i].x - f.pts[i - 1].x;
      const dy = f.pts[i].y - f.pts[i - 1].y;
      if (Math.hypot(dx, dy) < 0.5) {
        continue;
      }
      const d = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'E' : 'W') : dy > 0 ? 'S' : 'N';
      if (dir && d !== dir) {
        bends++;
      }
      dir = d;
    }
    // Rounded corners sample as two turns each.
    const corners = Math.round(bends / 2);
    if (corners > 4) {
      add('bends', `${f.id} has ${corners} bends`, { flows: [f] });
    }
  }
  // A flow that goes round one of its own ends: away from the end it later meets, coming back
  // within 8px of that shape anywhere but its first and last 14px.
  for (const f of flows) {
    const first = f.pts[0];
    const last = f.pts[f.pts.length - 1];
    const own = (p) =>
      shapes.filter(
        (s) =>
          !s.frame &&
          p.x >= s.box.l - 3 &&
          p.x <= s.box.r + 3 &&
          p.y >= s.box.t - 3 &&
          p.y <= s.box.b + 3
      );
    for (const [end, skipHead, skipTail] of [
      [own(first), 7, 0],
      [own(last), 0, 7],
    ]) {
      for (const s of end) {
        const zone = { l: s.box.l - 16, t: s.box.t - 16, r: s.box.r + 16, b: s.box.b + 16 };
        let away = false;
        let flagged = false;
        const pts = f.pts.slice(skipHead, f.pts.length - skipTail);
        for (const p of pts) {
          const inZone = p.x > zone.l && p.x < zone.r && p.y > zone.t && p.y < zone.b;
          if (!inZone) {
            away = true;
          } else if (away && skipHead && !flagged) {
            // left its start shape's zone, then came back to it
            flagged = true;
          }
        }
        // Count points inside the zone in the middle of the flow.
        const middle = f.pts.slice(10, -10);
        const near = middle.filter(
          (p) => p.x > zone.l && p.x < zone.r && p.y > zone.t && p.y < zone.b
        ).length;
        if (flagged || near > 12) {
          add('aroundOwnEnd', `${f.id} runs round ${s.id}`, { flows: [f], shapes: [s] });
        }
      }
    }
  }
  // A flow that runs along another shape's side, within 6px, for 16px or more.
  for (const f of flows) {
    const first = f.pts[0];
    const last = f.pts[f.pts.length - 1];
    for (const s of shapes) {
      if (s.frame) {
        continue;
      }
      const touchesEnd = [first, last].some(
        (p) =>
          p.x >= s.box.l - 12 && p.x <= s.box.r + 12 && p.y >= s.box.t - 12 && p.y <= s.box.b + 12
      );
      if (touchesEnd) {
        continue;
      }
      const band = { l: s.box.l - 6, t: s.box.t - 6, r: s.box.r + 6, b: s.box.b + 6 };
      const n = f.pts.filter(
        (p) => p.x > band.l && p.x < band.r && p.y > band.t && p.y < band.b
      ).length;
      if (n >= 8) {
        add('hugsShape', `${f.id} along ${s.id}`, { flows: [f], shapes: [s] });
      }
    }
  }
  // A flow label away from its own line, or on a lane or pool border.
  const borders = [
    ...svg.querySelectorAll('g.cluster rect.swimlane-body, g.cluster rect.pool-body'),
  ].map((r) => box(r.getBoundingClientRect()));
  for (const t of texts.filter((x) => x.kind === 'flowLabel')) {
    const f = flows.find((x) => x.id === t.owner);
    if (f) {
      // On its line, or right beside it.
      const d = Math.min(
        ...f.pts.map((p) =>
          Math.hypot(
            Math.max(t.box.l - p.x, 0, p.x - t.box.r),
            Math.max(t.box.t - p.y, 0, p.y - t.box.b)
          )
        )
      );
      if (d > 8) {
        add('labelAway', `label of ${t.owner} is ${Math.round(d)}px off its line`, { flows: [f] });
      }
    }
    for (const b of borders) {
      const hits =
        [b.l, b.r].some(
          (x) => x > t.box.l + 2 && x < t.box.r - 2 && t.box.b > b.t && t.box.t < b.b
        ) ||
        [b.t, b.b].some(
          (y) => y > t.box.t + 2 && y < t.box.b - 2 && t.box.r > b.l && t.box.l < b.r
        );
      if (hits) {
        add('labelOnBorder', `label of ${t.owner}`, aboutText(t));
        break;
      }
    }
  }
  // Envelopes: on another flow, on a crossing, on text or on a shape.
  for (const env of svg.querySelectorAll('g.bpmn-envelope')) {
    const b = box(env.getBoundingClientRect());
    const own = env.getAttribute('data-flow');
    const others = flows.filter(
      (f) => f.id !== own && f.pts.some((p) => p.x > b.l && p.x < b.r && p.y > b.t && p.y < b.b)
    );
    if (others.length) {
      add('envelopeOnLine', `envelope of ${own} on ${others.map((f) => f.id).join(', ')}`, {
        flows: flows.filter((f) => f.id === own),
      });
    }
    if (texts.some((t) => overlap(t.box, b)) || shapes.some((s) => !s.frame && overlap(s.box, b))) {
      add('envelopeOnLine', `envelope of ${own} on text or shape`, {
        flows: flows.filter((f) => f.id === own),
      });
    }
  }
  // Crossings between flows.
  const segmentsOf = (f) => {
    const out = [];
    for (let i = 1; i < f.pts.length; i++) {
      out.push([f.pts[i - 1], f.pts[i]]);
    }
    return out;
  };
  const cross = (a, b) => {
    const d = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
    const d1 = d(b[0], b[1], a[0]);
    const d2 = d(b[0], b[1], a[1]);
    const d3 = d(a[0], a[1], b[0]);
    const d4 = d(a[0], a[1], b[1]);
    return d1 * d2 < 0 && d3 * d4 < 0;
  };
  // The segments are 2px long, so two that cross lie in the same or in neighbouring 8px cells.
  const cellOf = (v) => Math.floor(v / 8);
  const segments = flows.map((f) => segmentsOf(f));
  const grids = segments.map((list) => {
    const grid = new Map();
    for (const s of list) {
      const k = `${cellOf(s[0].x)},${cellOf(s[0].y)}`;
      grid.set(k, [...(grid.get(k) ?? []), s]);
    }
    return grid;
  });
  const around = (grid, p) => {
    const out = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        out.push(...(grid.get(`${cellOf(p.x) + dx},${cellOf(p.y) + dy}`) ?? []));
      }
    }
    return out;
  };
  const crossed = new Set();
  for (let a = 0; a < flows.length; a++) {
    for (let b = a + 1; b < flows.length; b++) {
      let lastHit = -10;
      for (const [i, segment] of segments[a].entries()) {
        if (around(grids[b], segment[0]).some((s) => cross(segment, s))) {
          crossed.add(`${a},${b}`);
          if (i - lastHit > 3) {
            add('crossing', `${flows[a].id} x ${flows[b].id}`, { flows: [flows[a], flows[b]] });
          }
          lastHit = i;
        }
      }
    }
  }
  // Flows along one track. Two flows that leave one shape, or reach one, may share it: however a
  // reader pairs their ends, they read what was written. Any other two join elements that have
  // nothing to do with each other.
  const TRACK = 3;
  // Two flows that cross and also run this close beside each other, for this long, are easily
  // followed into each other: the crossing is hidden in what looks like one line.
  const BESIDE = 8;
  const TANGLE = 24;
  const longestRun = (a, b, near) => {
    let run = 0;
    let longest = 0;
    for (const p of flows[b].pts) {
      const hit = around(grids[a], p).some(
        ([q]) => Math.abs(q.x - p.x) < near && Math.abs(q.y - p.y) < near
      );
      run = hit ? run + 1 : 0;
      longest = Math.max(longest, run);
    }
    return longest * 2;
  };
  for (let a = 0; a < flows.length; a++) {
    for (let b = a + 1; b < flows.length; b++) {
      const A = flows[a];
      const B = flows[b];
      const ends = [declaredOf(A), declaredOf(B)];
      const same = (side) =>
        ends[0] && ends[1] && ends[0][side].some((id) => ends[1][side].includes(id));
      const trunk = same('from') || same('to');
      const shared = longestRun(a, b, TRACK);
      if (shared <= 6 + 4) {
        // A plain crossing is within reach for about twice that distance.
        const beside = crossed.has(`${a},${b}`) && !trunk ? longestRun(a, b, BESIDE) : 0;
        if (beside > 2 * BESIDE + TANGLE) {
          add('tangled', `${A.id} and ${B.id} cross and run ${beside}px side by side`, {
            flows: [A, B],
          });
        }
        continue;
      }
      add(trunk ? 'sharedTrunk' : 'lineOnLine', `${A.id} and ${B.id} share ${shared}px`, {
        flows: [A, B],
      });
    }
  }
  for (let a = 0; a < texts.length; a++) {
    for (let b = a + 1; b < texts.length; b++) {
      if (overlap(texts[a].box, texts[b].box)) {
        add(
          'textOnText',
          `${texts[a].kind} of ${texts[a].owner} and ${texts[b].kind} of ${texts[b].owner}`,
          {
            flows: [...aboutText(texts[a]).flows, ...aboutText(texts[b]).flows],
            shapes: [...aboutText(texts[a]).shapes, ...aboutText(texts[b]).shapes],
          }
        );
      }
    }
    for (const s of shapes) {
      if (texts[a].node === s.node) {
        continue;
      }
      if (s.frame) {
        // Text inside a frame is its content; only its border band counts.
        const inner = shrink(s.box, 4);
        const t = texts[a].box;
        if (t.l > inner.l && t.r < inner.r && t.t > inner.t && t.b < inner.b) {
          continue;
        }
        if (t.r < s.box.l || t.l > s.box.r || t.b < s.box.t || t.t > s.box.b) {
          continue;
        }
        const crossesBorder = !(t.l > s.box.l && t.r < s.box.r && t.t > s.box.t && t.b < s.box.b);
        if (crossesBorder || t.t < inner.t || t.b > inner.b || t.l < inner.l || t.r > inner.r) {
          if (texts[a].owner === s.id) {
            continue;
          }
          add('textOnShape', `${texts[a].kind} of ${texts[a].owner} on frame ${s.id}`, {
            flows: aboutText(texts[a]).flows,
            shapes: [...aboutText(texts[a]).shapes, s],
          });
        }
        continue;
      }
      // A text of an element inside a frame sits on the frame's inside: fine.
      if (overlap(texts[a].box, shrink(s.box, 1))) {
        add('textOnShape', `${texts[a].kind} of ${texts[a].owner} on ${s.id}`, {
          flows: aboutText(texts[a]).flows,
          shapes: [...aboutText(texts[a]).shapes, s],
        });
      }
    }
  }
  // Flows that meet a flat-sided shape at, or within its corner radius (and a few px) of, a
  // corner.
  for (const f of flows) {
    for (const end of [f.pts[0], f.pts[f.pts.length - 1]]) {
      for (const s of shapes) {
        if (s.corner === undefined) {
          continue;
        }
        const { l, t, r, b } = s.box;
        const onV =
          (Math.abs(end.x - l) < 3 || Math.abs(end.x - r) < 3) && end.y > t - 3 && end.y < b + 3;
        const onH =
          (Math.abs(end.y - t) < 3 || Math.abs(end.y - b) < 3) && end.x > l - 3 && end.x < r + 3;
        if (!onV && !onH) {
          continue;
        }
        const along = onH ? Math.min(end.x - l, r - end.x) : Math.min(end.y - t, b - end.y);
        if (along < s.corner) {
          add('cornerPort', `${f.id} at a corner of ${s.id}`, { flows: [f], shapes: [s] });
          break;
        }
      }
    }
  }
  // Flows at a boundary event: the line must meet the event's ring, and its first leg must run
  // outside the host the event sits on, not under it.
  for (const f of flows) {
    for (const [end, leg] of [
      [f.pts[0], f.pts.slice(1, 9)],
      [f.pts[f.pts.length - 1], f.pts.slice(-9, -1)],
    ]) {
      const ev = shapes.find(
        (s) =>
          s.boundary &&
          (!declaredOf(f) || [...declaredOf(f).from, ...declaredOf(f).to].includes(s.id)) &&
          end.x >= s.box.l - 6 &&
          end.x <= s.box.r + 6 &&
          end.y >= s.box.t - 6 &&
          end.y <= s.box.b + 6
      );
      if (!ev) {
        continue;
      }
      const cx = (ev.box.l + ev.box.r) / 2;
      const cy = (ev.box.t + ev.box.b) / 2;
      const r = (ev.box.r - ev.box.l) / 2;
      // The host: the shape whose border runs through the event's centre.
      const host = shapes.find(
        (s) =>
          s !== ev &&
          !s.boundary &&
          (((Math.abs(cx - s.box.l) < 3 || Math.abs(cx - s.box.r) < 3) &&
            cy >= s.box.t - 2 &&
            cy <= s.box.b + 2) ||
            ((Math.abs(cy - s.box.t) < 3 || Math.abs(cy - s.box.b) < 3) &&
              cx >= s.box.l - 2 &&
              cx <= s.box.r + 2))
      );
      const offRing = Math.abs(Math.hypot(end.x - cx, end.y - cy) - r) > 4;
      const under =
        host &&
        leg.some(
          (p) =>
            Math.hypot(p.x - cx, p.y - cy) > r + 1 &&
            p.x >= host.box.l - 1 &&
            p.x <= host.box.r + 1 &&
            p.y >= host.box.t - 1 &&
            p.y <= host.box.b + 1
        );
      if (offRing || under) {
        add('boundaryLeg', `${f.id} at ${ev.id} ${offRing ? 'off its ring' : 'under its host'}`, {
          flows: [f],
          shapes: [ev],
        });
      }
    }
  }
  // Shapes and captions outside the innermost lane or pool body holding the shape's centre.
  const bodies = [
    ...svg.querySelectorAll('g.cluster rect.swimlane-body, g.cluster rect.pool-body'),
  ].map((r) => box(r.getBoundingClientRect()));
  const pokesOut = (b, body) =>
    b.l < body.l - 1 || b.r > body.r + 1 || b.t < body.t - 1 || b.b > body.b + 1;
  for (const s of shapes) {
    const cx = (s.box.l + s.box.r) / 2;
    const cy = (s.box.t + s.box.b) / 2;
    const holding = bodies
      .filter((b) => cx > b.l && cx < b.r && cy > b.t && cy < b.b)
      .sort((a, b) => area(a) - area(b))[0];
    if (!holding) {
      // In a diagram with lanes, a shape whose centre lies in none of them hangs outside.
      if (bodies.length) {
        add('outsideLane', `${s.id} outside every lane`, { shapes: [s] });
      }
      continue;
    }
    if (pokesOut(s.box, holding)) {
      add('outsideLane', `${s.id} past its lane`, { shapes: [s] });
    }
    const caption = texts.find((t) => t.kind === 'caption' && t.node === s.node);
    if (caption && pokesOut(caption.box, holding)) {
      add('outsideLane', `caption of ${s.id} past its lane`, { shapes: [s] });
    }
  }
  for (let a = 0; a < shapes.length; a++) {
    for (let b = a + 1; b < shapes.length; b++) {
      const A = shapes[a];
      const B = shapes[b];
      if (A.boundary || B.boundary) {
        continue;
      }
      const contains = (x, y) =>
        x.box.l <= y.box.l && x.box.r >= y.box.r && x.box.t <= y.box.t && x.box.b >= y.box.b;
      if ((A.frame && contains(A, B)) || (B.frame && contains(B, A))) {
        continue;
      }
      if (overlap(A.box, B.box)) {
        add('shapeOnShape', `${A.id} and ${B.id}`, { shapes: [A, B] });
      }
    }
  }
  return issues;
}

/** Every kind of defect `measure` reports. */
export const KINDS = [
  'lineThroughShape',
  'lineThroughOwnEnd',
  'endOff',
  'lineThroughText',
  'lineOnLine',
  'tangled',
  'sharedTrunk',
  'textOnText',
  'textOnShape',
  'shapeOnShape',
  'aroundOwnEnd',
  'hugsShape',
  'labelAway',
  'labelOnBorder',
  'envelopeOnLine',
  'detour',
  'bends',
  'crossing',
  'outsideLane',
  'boundaryLeg',
  'cornerPort',
];

/** Defects that can make a reader take the process for another one. */
export const MISLEADING = [
  'lineThroughShape',
  'lineThroughOwnEnd',
  'endOff',
  'lineOnLine',
  'tangled',
  'shapeOnShape',
];

/** Defects that hide a text or put it in doubt whose it is. */
export const UNREADABLE = [
  'lineThroughText',
  'textOnText',
  'textOnShape',
  'labelAway',
  'envelopeOnLine',
  'outsideLane',
];
