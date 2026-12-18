import { createHash } from "node:crypto";
import {
  registeredMatch,
  rosterText,
  nicknameSuggestions,
  nicknameSkeleton,
  readingSuggestions,
} from "./matching.mjs";
import {
  gameNickname,
  nicknameKey,
  visibleNickname,
  aliasKey,
} from "./nickname-memory.mjs";
export function independentReadings(words) {
  const groups = new Map();
  for (const w of words) {
    const key = w.kind === "raid-cell" ? (w.slotKey ?? w.region) : w.line;
    groups.set(key, [...(groups.get(key) ?? []), w]);
  }
  return [...groups].map(([region, observations]) => {
    const votes = new Map();
    for (const word of observations) {
      const text = visibleNickname(word.text);
      if (!text) continue;
      const k = aliasKey(text);
      let v = votes.get(k);
      if (!v) {
        v = {
          text,
          confidences: [],
          passes: new Set(),
          treatments: new Set(),
          unbiased: false,
        };
        votes.set(k, v);
      }
      v.confidences.push(Math.max(0, word.confidence));
      v.passes.add(word.pass ?? word.line);
      v.treatments.add(String(word.pass ?? "generic").split(":")[0]);
      v.unbiased ||= word.unbiased !== false;
    }
    const ranked = [...votes.values()]
      .map((v) => ({
        ...v,
        confidence:
          v.confidences.reduce((a, b) => a + b, 0) / v.confidences.length,
      }))
      .sort(
        (a, b) =>
          b.confidence +
          Math.min(3, b.passes.size) * 12 +
          b.treatments.size * 8 +
          (b.unbiased ? 10 : 0) -
          (a.confidence +
            Math.min(3, a.passes.size) * 12 +
            a.treatments.size * 8 +
            (a.unbiased ? 10 : 0)),
      );
    const best = ranked[0],
      first = observations[0],
      visible = best?.text ?? "",
      imageKey = first.imageKey ?? "",
      key =
        first.slotKey ??
        createHash("sha256")
          .update(imageKey + ":" + String(region))
          .digest("hex");
    return {
      key,
      region,
      imageKey,
      visible,
      confidence: best?.confidence ?? 0,
      passes: best?.passes.size ?? 0,
      unbiased: best?.unbiased ?? false,
      truncated:
        observations.some((w) => w.clipped === true) || /[.…_-]$/.test(visible),
      engine: first.engine,
      uncertain: observations.some((w) => w.uncertain === true),
      box: first.box,
      group: first.group,
      raidLeader: observations.some(
        (w) =>
          w.raidLeader === true ||
          (w.raidLeader === undefined && /^\s*👑/u.test(w.text)),
      ),
      countMismatch: observations.some((w) => w.countMismatch === true),
      verifiedCell: first.kind === "raid-cell",
      variants: [...votes.values()].map((v) => v.text),
      observations,
      alternatives: ranked
        .slice(0, 6)
        .map((v) => ({ text: v.text, confidence: v.confidence })),
    };
  });
}
function exactMember(name, members) {
  return registeredMatch(name, members);
}
// A model uncertainty flag describes the pixels. A complete literal match can
// still identify an isolated registry member, even when GPT assigned 30/100.
function exactReadingMember(reading, members, suggestions) {
  const match = registeredMatch(reading.visible, members);
  if (!match || !reading.unbiased || reading.truncated) return null;
  if (!reading.uncertain && reading.confidence >= 70) return match;
  if (
    reading.engine !== "gpt" ||
    !reading.verifiedCell ||
    !reading.uncertain ||
    nicknameSkeleton(reading.visible).length < 3 ||
    suggestions.some((other) => other.id !== match.id && other.matchCost <= 1.4)
  )
    return null;
  return match;
}

function isolatedCandidate(suggestions, id) {
  const [best, next] = suggestions;
  return best?.id === id && (!next || next.matchCost - best.matchCost >= 1);
}

function reliableVisionCell(reading) {
  return (
    reading.verifiedCell &&
    reading.unbiased &&
    reading.engine === "gpt" &&
    Number.isFinite(reading.confidence) &&
    reading.confidence >= 30
  );
}

// A two-letter prefix alone is ambiguous. A configured crown applies only to
// this exact cell, while its account is active and still uses that prefix.
function raidLeaderMember(reading, memory, members) {
  const rule = memory.leaderRule;
  if (
    !rule ||
    !reading.raidLeader ||
    !reliableVisionCell(reading) ||
    memory.conflict
  )
    return null;
  const prefix = nicknameSkeleton(rule.prefix);
  if (
    prefix.length !== 2 ||
    !reading.variants.every(
      (text) => /\p{L}{2}/u.test(text) && nicknameSkeleton(text) === prefix,
    )
  )
    return null;
  if (
    members.some((m) =>
      [m.nickname, ...(m.aliases ?? [])].some(
        (n) => nicknameSkeleton(n) === prefix,
      ),
    )
  )
    return null;
  const member = members.find((m) => m.id === rule.memberId);
  if (
    !member ||
    !nicknameSkeleton(member.nickname).startsWith(prefix) ||
    (memory.name && registeredMatch(memory.name, members)?.id !== member.id)
  )
    return null;
  return member;
}

// Manual examples can corroborate an otherwise uncertain reading. They never
// override another current account, a similarly ranked candidate or a guest.
function reviewedMember(reading, memory, members) {
  const record = memory.reviewed;
  if (
    !record ||
    record.samples < 2 ||
    memory.conflict ||
    !reliableVisionCell(reading) ||
    !(reading.truncated || reading.uncertain)
  )
    return null;
  const raw = nicknameSkeleton(reading.visible);
  const member = registeredMatch(record.nickname, members);
  if (
    raw.length < 5 ||
    !member ||
    !isolatedCandidate(reading.suggestions, member.id)
  )
    return null;
  const targets = [member.nickname, ...(member.aliases ?? [])].map(
    nicknameSkeleton,
  );
  if (targets.some((t) => t.startsWith(raw) && raw.length / t.length >= 0.5))
    return member;
  // Recurring OCR substitutions require stronger evidence. For an incomplete
  // word accept at most one extra, missing or different letter after the start.
  if (record.samples < 3 || raw.length < 6) return null;
  if (reading.truncated)
    return reading.suggestions[0].matchCost <= 1.55 &&
      targets.some(
        (t) =>
          t.length > raw.length &&
          t.startsWith(raw.slice(0, 3)) &&
          raw.length / t.length >= 0.5,
      )
      ? member
      : null;
  if (
    reading.suggestions[0].matchCost <= 2 &&
    targets.some(
      (t) =>
        t.length === raw.length &&
        t[0] === raw[0] &&
        [...t].filter((c, i) => raw[i] !== c).length <= 2,
    )
  )
    return member;
  return null;
}

// Only a clear raid-cell reading with a strong, isolated registry candidate
// can be accepted automatically. Keep the original image text for review.
export function automaticSimilarMember(reading, members) {
  if (
    !reading.verifiedCell ||
    reading.uncertain ||
    !reading.unbiased ||
    reading.confidence < 85 ||
    (reading.engine !== "gpt" && reading.passes < 2)
  )
    return null;
  const raw = nicknameSkeleton(reading.visible);
  if (raw.length < 5) return null;
  const candidates =
    reading.suggestions ?? nicknameSuggestions(reading.visible, members);
  const [best] = candidates;
  if (!best || best.matchCost > 1.4 || !isolatedCandidate(candidates, best.id))
    return null;
  const targets = [best.nickname, ...(best.aliases ?? [])].map(
    nicknameSkeleton,
  );
  const clearBeginning = targets.some(
    (target) =>
      target.slice(0, 3) === raw.slice(0, 3) &&
      (reading.truncated
        ? target.startsWith(raw) &&
          raw.length / target.length >= (raw.length >= 6 ? 0.5 : 0.75)
        : Math.abs(target.length - raw.length) <= 1),
  );
  return clearBeginning ? members.find((m) => m.id === best.id) : null;
}
export function recognizeIndependentRoster(
  words,
  members,
  { recall = () => ({}) } = {},
) {
  const readings = independentReadings(words),
    selected = new Map(),
    guests = [],
    unresolved = [],
    unresolvedKeys = [];
  const singleCrown = readings.filter((r) => r.raidLeader).length === 1;
  for (const reading of readings) {
    const memory = recall(reading) ?? {};
    let name = null,
      member = null;
    reading.suggestions = nicknameSuggestions(reading.visible, members);
    const registered = exactReadingMember(
      reading,
      members,
      reading.suggestions,
    );
    const leader = singleCrown && raidLeaderMember(reading, memory, members);
    const reviewed = reviewedMember(reading, memory, members);
    const remembered = memory.name && exactMember(memory.name, members);
    if (leader && !registered) {
      member = leader;
      name = member.nickname;
      reading.origin = "raid-leader";
    } else if (reviewed && (!registered || registered.id === reviewed.id)) {
      member = reviewed;
      name = member.nickname;
      reading.origin = "confirmed-prefix";
    } else if (registered) {
      member = registered;
      name = member.nickname;
      reading.origin = "registry";
    } else if (
      remembered &&
      nicknameSkeleton(reading.visible).length > 2 &&
      !memory.conflict &&
      !reading.truncated &&
      !reading.uncertain &&
      (!reading.suggestions.length ||
        isolatedCandidate(reading.suggestions, remembered.id))
    ) {
      member = remembered;
      name = member.nickname;
      reading.origin = "memory";
    } else if (!memory.conflict) {
      const similar = automaticSimilarMember(reading, members);
      const prior =
        memory.reviewed?.nickname ?? memory.name ?? memory.names?.[0];
      if (
        similar &&
        (!prior || exactMember(prior, members)?.id === similar.id)
      ) {
        member = similar;
        name = member.nickname;
        reading.origin = "automatic-similar";
      } else if (
        memory.name &&
        nicknameSkeleton(reading.visible).length > 2 &&
        !reading.truncated &&
        !reading.uncertain &&
        reading.suggestions.length === 0
      ) {
        name = gameNickname(memory.name);
        reading.origin = "memory";
      } else if (
        reading.verifiedCell &&
        !reading.truncated &&
        reading.confidence >= 85 &&
        (reading.passes >= 2 || reading.engine === "gpt") &&
        !reading.uncertain &&
        reading.unbiased &&
        nicknameKey(reading.visible).replace(/[^\p{L}\p{N}]/gu, "").length >=
          4 &&
        // A one-letter OCR error must not turn a registered player into a
        // confidently "new" guest. Offer the close player for review instead.
        reading.suggestions.length === 0
      ) {
        name = gameNickname(reading.visible);
        reading.origin = "read-from-image";
      }
    }
    reading.status = [
      "automatic-similar",
      "confirmed-prefix",
      "raid-leader",
    ].includes(reading.origin)
      ? "автосопоставлено"
      : member
        ? "точно"
        : reading.truncated || reading.uncertain
          ? "ручная проверка"
          : reading.suggestions.length
            ? "похожие"
            : "не найден";
    if (name && (member || guests.length < 50)) {
      reading.name = name;
      reading.memberId = member?.id ?? null;
      reading.pending = false;
      if (member) selected.set(member.id, member);
      else if (!guests.includes(name)) guests.push(name);
    } else {
      reading.pending = true;
      reading.memoryCandidates = [
        ...new Set(
          [
            memory.name,
            memory.reviewed?.nickname,
            ...(memory.names ?? []),
          ].filter(Boolean),
        ),
      ];
      if (nicknameSkeleton(reading.visible).length === 2)
        reading.suggestions = readingSuggestions(reading, members);
      unresolved.push(
        reading.visible ||
          `Ячейка ${readings.indexOf(reading) + 1}: ник не прочитан`,
      );
      unresolvedKeys.push(reading.key);
    }
  }
  return {
    members: [...selected.values()],
    guests,
    unresolved,
    unresolvedKeys,
    readings,
    detectedSlots: readings.filter((r) => r.verifiedCell).length,
  };
}
// Reconcile only unresolved keyed rows when reopening an existing review.
export function refreshExactRoster(draft) {
  const { roster } = draft;
  for (const reading of roster.readings ?? []) {
    if (!reading.pending || reading.ignored) continue;
    const index = roster.unresolvedKeys?.indexOf(reading.key) ?? -1;
    if (index < 0) continue;
    const members = draft.catalog.members;
    const member = exactReadingMember(
      reading,
      members,
      nicknameSuggestions(reading.visible, members),
    );
    if (!member) continue;
    if (!roster.members.some((m) => m.id === member.id))
      roster.members.push(member);
    Object.assign(reading, {
      memberId: member.id,
      name: member.nickname,
      pending: false,
      origin: "registry",
      status: "точно",
    });
    roster.unresolved.splice(index, 1);
    roster.unresolvedKeys.splice(index, 1);
  }
}
export function manuallyReadRoster(text, members) {
  const result = { members: [], guests: [], unresolved: [] };
  for (const raw of text
    .split(/[\n,;]+/u)
    .map((s) => s.trim())
    .filter(Boolean)) {
    const known = rosterText(raw, members);
    result.members.push(...known.members);
    result.guests.push(...known.guests);
    for (const unknown of known.unresolved) {
      const name = raw.startsWith("?") ? null : gameNickname(unknown);
      if (name) result.guests.push(name);
      else result.unresolved.push(unknown);
    }
  }
  result.members = [...new Map(result.members.map((m) => [m.id, m])).values()];
  result.guests = [...new Set(result.guests)];
  if (result.guests.length > 50) throw Error("TOO_MANY_GUESTS");
  return result;
}
export function resolveReading(draft, index, name, origin = "manual") {
  const valid = gameNickname(name);
  if (!valid) throw Error("INVALID_NICKNAME");
  const reading = draft.roster.readings?.find(
      (r) => r.key === draft.roster.unresolvedKeys?.[index],
    ),
    member = exactMember(valid, draft.catalog.members);
  if (member) {
    if (!draft.roster.members.some((m) => m.id === member.id))
      draft.roster.members.push(member);
  } else {
    if (
      !draft.roster.guests.includes(valid) &&
      draft.roster.guests.length >= 50
    )
      throw Error("TOO_MANY_GUESTS");
    draft.roster.guests = [...new Set([...draft.roster.guests, valid])];
  }
  if (reading) {
    Object.assign(reading, {
      name: valid,
      memberId: member?.id ?? null,
      pending: false,
      origin,
      status: "подтверждён вручную",
    });
  }
  draft.roster.unresolved.splice(index, 1);
  draft.roster.unresolvedKeys?.splice(index, 1);
  return reading
    ? {
        name: valid,
        key: reading.key,
        imageKey: reading.imageKey,
        variants: reading.variants,
      }
    : null;
}

export function correctAnyReading(draft, key, name) {
  const reading = draft.roster.readings?.find((r) => r.key === key);
  if (!reading) throw Error("DRAFT_CHANGED");
  const pending = draft.roster.unresolvedKeys?.indexOf(key) ?? -1;
  if (pending >= 0)
    return resolveReading(draft, pending, name, "manual-correction");
  const valid = gameNickname(name);
  if (!valid) throw Error("INVALID_NICKNAME");
  const previous = { name: reading.name, memberId: reading.memberId },
    member = exactMember(valid, draft.catalog.members);
  if (
    !member &&
    !draft.roster.guests.includes(valid) &&
    draft.roster.guests.length >= 50
  )
    throw Error("TOO_MANY_GUESTS");
  Object.assign(reading, {
    name: valid,
    memberId: member?.id ?? null,
    pending: false,
    ignored: false,
    origin: "manual-correction",
    status: "подтверждён вручную",
  });
  if (
    previous.memberId &&
    !draft.roster.readings.some(
      (r) => r !== reading && !r.ignored && r.memberId === previous.memberId,
    )
  )
    draft.roster.members = draft.roster.members.filter(
      (m) => m.id !== previous.memberId,
    );
  if (
    previous.name &&
    !previous.memberId &&
    !draft.roster.readings.some(
      (r) =>
        r !== reading && !r.ignored && r.name === previous.name && !r.memberId,
    )
  )
    draft.roster.guests = draft.roster.guests.filter(
      (n) => n !== previous.name,
    );
  if (member) {
    if (!draft.roster.members.some((m) => m.id === member.id))
      draft.roster.members.push(member);
  } else draft.roster.guests = [...new Set([...draft.roster.guests, valid])];
  return {
    name: valid,
    key: reading.key,
    imageKey: reading.imageKey,
    variants: reading.variants,
  };
}
