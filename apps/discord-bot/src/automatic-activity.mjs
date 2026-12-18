// Use only known names and aliases. A partial match can change attendance and pay.
function normalize(value) {
  return value
    .normalize("NFC")
    .toLowerCase()
    .replaceAll("ё", "е")
    .replace(/[‐‑‒–—]/g, "-")
    .replace(/[\s_]+/g, " ")
    .trim();
}

const titles = new Map();
function register(mode, source, ...groups) {
  for (const names of groups) {
    const rule = { mode, source };
    for (const name of names) titles.set(normalize(name), rule);
  }
}
register(
  "raid",
  "mini_rb",
  ["АГЛ", "АГЛ Т1", "AGL"],
  ["АГЛ Т2", "AGL Т2", "Т2 Ашьяра", "Ашьяра Т2", "Змея Т2"],
  [
    "Разъярённая Секехмет",
    "Разъярённая Секехмет (Кошка)",
    "Секехмет",
    "Кошка",
    "Р Кошка",
  ],
  ["Разъярённый Морфеос", "Морфеос", "Морф", "Р Морф", "Р Морфеос"],
  [
    "Разъярённая Марли",
    "Разъярённая Марля",
    "Марли",
    "Марли Т2",
    "Т2 Марля",
    "Марля Т2",
    "Т2 Марли",
    "Марля",
    "Р Марли",
  ],
);
register(
  "pvp",
  "prime",
  ["Алтарь", "Пепелки", "Пепелка", "Алтар"],
  ["Фесаникс", "Феса", "Фес"],
);
register(
  "raid",
  "prime",
  ["Авиара", "Авияра"],
  ["Ксанатос", "Дракон", "Драк", "Дракона", "Ксан"],
  ["Калидис", "Калида"],
  ["Анталлон", "Анталон", "Ант", "Антоха"],
  ["Голиаф", "Жук"],
  ["Левиафан", "Лева", "Левик", "Левик Т1", "Левиафан Т1"],
  ["Разъярённый Левиафан", "Р Левиафан", "Левик Т2", "Левиафан Т2"],
  ["Кракен", "Краккен", "Кракен Т1"],
  ["Разъярённый Кракен", "Р Кракен", "Кракен Т2"],
  ["Калеиль", "Калиель"],
  ["Месания"],
);

function titleRule(name) {
  return titles.get(
    name
      .replace(/^р\. ?/, "р ")
      .replace(
        /^(агл|agl|змея|марли|марля|левик|левиафан|кракен)[ -]?(?=[тt] ?[12]$)/,
        "$1 ",
      )
      .replace(/(^| )[тt] ?(?=[12](?: |$))/g, "$1т"),
  );
}

const modes = new Map([
  ["pve", "raid"],
  ["пве", "raid"],
  ["pvp", "pvp"],
  ["пвп", "pvp"],
]);
const sources = new Map([
  ["прайм", "prime"],
  ["prime", "prime"],
  ["минирб", "mini_rb"],
  ["minirb", "mini_rb"],
]);

const titleWords = new Set(
  [...titles.keys()].flatMap((name) => name.split(" ")),
);

function looksLikeLabel(value) {
  return value
    .split(/[^\p{L}\p{N}]+/u)
    .some(
      (word) => titleWords.has(word) || modes.has(word) || sources.has(word),
    );
}

function parseLabel(value) {
  // Guild captions sometimes end with a loot amount ("Морф 6к",
  // "АГЛ 1000х3"). Amounts are never weights or inventory instructions.
  const amount =
    / +(?:\d{3,7}|\d{1,3}[кk])(?: *[+хx×] *(?:\d{1,7}|\d{1,3}[кk]))*$/u;
  const words = value
    .replace(amount, "")
    .replace(/мини[ -]рб/g, "минирб")
    .replace(/mini[ -]rb/g, "minirb")
    .replace(/[xх×] *(?=[0-9])/g, " x")
    .split(/ +/);
  let mode, source, weight;
  const name = [];
  for (const word of words) {
    const coefficient = /^x(\d{1,4})(?:[.,](\d{1,2}))?$/.exec(word);
    if (coefficient) {
      if (weight !== undefined) return null;
      weight =
        Number(coefficient[1]) * 100 +
        Number((coefficient[2] ?? "").padEnd(2, "0"));
    } else if (modes.has(word)) {
      if (mode) return null;
      mode = modes.get(word);
    } else if (sources.has(word)) {
      if (source) return null;
      source = sources.get(word);
    } else if (word) name.push(word);
  }
  const rule = titleRule(name.join(" "));
  if (
    !rule ||
    (mode && mode !== rule.mode) ||
    (source && source !== rule.source)
  )
    return null;
  return { rule, weight };
}

export function inferActivity({
  content = "",
  filename = "",
  activities,
} = {}) {
  if (
    typeof content !== "string" ||
    typeof filename !== "string" ||
    !Array.isArray(activities)
  )
    return null;
  const text = normalize(content);
  const stem = normalize(filename.replace(/\.(?:png|jpe?g|webp)$/i, ""));
  const caption = parseLabel(text);
  const file = parseLabel(stem);
  // A nonempty caption is authoritative. Never ignore prose in favor of a filename.
  if (text && !caption) return null;
  // Ignore generic filenames, but not a second ambiguous or contradictory label.
  if (!file && looksLikeLabel(stem)) return null;
  const rule = (caption ?? file)?.rule;
  if (!rule) return null;
  if (file && caption) {
    if (file.rule !== rule) return null;
    if (
      file.weight !== undefined &&
      caption.weight !== undefined &&
      file.weight !== caption.weight
    )
      return null;
  }
  const matches = activities.filter(
    (activity) =>
      typeof activity?.name === "string" &&
      titleRule(normalize(activity.name)) === rule,
  );
  if (matches.length !== 1) return null;
  const activity = matches[0];
  const weight = caption?.weight ?? file?.weight ?? activity.weight;
  if (!Number.isInteger(weight) || weight < 1 || weight > 100000) return null;
  return { activity, mode: rule.mode, source: rule.source, weight };
}

// Automatic writes require one usable raid cell per distinct participant.
// Never turn an OCR failure or a repeated reading into a partial attendance list.
export function reviewReason(d) {
  if (d.lootImages.length || d.loot.items.length || d.loot.unresolved.length)
    return "Есть скриншоты дропа. Проверьте предметы и сохраните активность.";
  if (
    !d.rosterAnalyzed ||
    d.visionFailed ||
    !d.roster.members.length ||
    d.evidence.length !== 1 ||
    d.evidence[0].kind !== "roster"
  )
    return "Не удалось подтвердить состав. Проверьте скриншот и ники.";
  if (d.roster.readings?.some((r) => r.countMismatch))
    return "Количество игроков на скрине не совпало со списком. Проверьте состав вручную.";
  if (d.roster.unresolved.length)
    return "Остались спорные ники. Уточните их и сохраните активность.";
  const cells = d.roster.readings ?? [];
  if (
    cells.length !== d.roster.members.length + d.roster.guests.length ||
    cells.some(
      (r) =>
        !r.verifiedCell ||
        !r.unbiased ||
        !r.name ||
        r.pending ||
        r.ignored ||
        !Number.isFinite(r.confidence) ||
        (r.origin === "raid-leader" && !r.raidLeader) ||
        (r.origin === "confirmed-prefix" || r.origin === "raid-leader"
          ? !r.memberId || r.engine !== "gpt" || r.confidence < 30
          : r.uncertain ||
            r.confidence < 85 ||
            (r.truncated && r.origin !== "automatic-similar")),
    )
  )
    return "Есть неуверенные или повторяющиеся ники. Подтвердите состав вручную.";
  return null;
}

export function isScreenshot(a) {
  return (
    /^image\/(png|jpe?g|webp)$/i.test(a.contentType ?? a.content_type ?? "") ||
    /\.(png|jpe?g|webp)$/i.test(a.name ?? a.filename ?? "")
  );
}
