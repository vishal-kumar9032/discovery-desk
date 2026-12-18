// Grouping findings into themes. The model proposes the groups; applyGroups()
// checks them (every finding used once, no mixing of types) and turns them into
// themes. singleThemes() is only for a run with one finding, where there is
// nothing to group.

export const TYPE_ORDER = ['pain', 'workaround', 'wtp'];

/** One theme per finding. */
export function singleThemes(findings) {
  return buildThemes(findings.map((f) => ({ ids: [f.id], title: f.summary })), findings, 'single');
}

/** Check a model's grouping and fill any gaps so no finding is lost or duplicated. */
export function applyGroups(proposed, findings) {
  const byId = new Map(findings.map((f) => [f.id, f]));
  const used = new Set();
  const groups = [];
  const problems = [];
  for (const g of Array.isArray(proposed) ? proposed : []) {
    const ids = (Array.isArray(g.ids) ? g.ids : []).map(String).filter((id) => {
      if (!byId.has(id)) { problems.push(`unknown id ${id}`); return false; }
      if (used.has(id)) { problems.push(`${id} used twice`); return false; }
      used.add(id);
      return true;
    });
    if (!ids.length) continue;
    // Never mix types inside one theme: split if the model did.
    for (const type of TYPE_ORDER) {
      const part = ids.filter((id) => byId.get(id).type === type);
      if (!part.length) continue;
      if (part.length !== ids.length) problems.push(`theme "${g.title}" mixed types and was split`);
      groups.push({ ids: part, title: part.length === ids.length ? cleanTitle(g.title) : null });
    }
  }
  const missing = findings.filter((f) => !used.has(f.id));
  if (missing.length) {
    problems.push(`${missing.length} finding(s) left out by the model were kept as themes of their own`);
    for (const f of missing) groups.push({ ids: [f.id], title: f.summary });
  }
  return { themes: buildThemes(groups, findings, 'ai'), problems };
}

function cleanTitle(t) {
  const s = String(t || '').replace(/\s+/g, ' ').trim().replace(/^["']|["']$/g, '');
  return s ? s.slice(0, 90) : null;
}

function majority(values) {
  const c = {};
  for (const v of values) c[v] = (c[v] || 0) + 1;
  return Object.entries(c).sort((a, b) => b[1] - a[1])[0]?.[0];
}

function buildThemes(groups, findings, method) {
  const byId = new Map(findings.map((f) => [f.id, f]));
  const themes = groups.map((g, k) => {
    const fs = g.ids.map((id) => byId.get(id));
    const interviews = [...new Set(fs.map((f) => f.interviewId))];
    const stances = fs.map((f) => f.stance);
    const contra = stances.filter((s) => s === 'contradicts').length;
    const sup = stances.filter((s) => s === 'supports').length;
    const stance = contra && sup ? 'mixed' : contra ? 'contradicts' : sup ? 'supports' : majority(stances) || 'neutral';
    // Title: the model's if given, else the first finding's summary.
    const title = g.title || fs[0].summary;
    return {
      id: `T${k + 1}`,
      type: fs[0].type,
      title,
      originalTitle: title,
      findingIds: g.ids,
      interviewIds: interviews,
      stance,
      method,
      status: 'pending',
    };
  });
  return themes.sort(
    (a, b) => TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type) || b.interviewIds.length - a.interviewIds.length,
  ).map((t, i) => ({ ...t, id: `T${i + 1}` }));
}

/** Recount a theme after the founder removed or moved evidence. */
export function refreshTheme(theme, findings) {
  const byId = new Map(findings.map((f) => [f.id, f]));
  const fs = theme.findingIds.map((id) => byId.get(id)).filter(Boolean);
  const stances = fs.map((f) => f.stance);
  const contra = stances.includes('contradicts');
  const sup = stances.includes('supports');
  return {
    ...theme,
    findingIds: fs.map((f) => f.id),
    interviewIds: [...new Set(fs.map((f) => f.interviewId))],
    stance: contra && sup ? 'mixed' : contra ? 'contradicts' : sup ? 'supports' : 'neutral',
  };
}
