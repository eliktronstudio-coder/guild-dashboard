import { test } from "node:test";
import assert from "node:assert/strict";
import { inferActivity } from "../src/automatic-activity.mjs";

const rules = [
  [
    "raid",
    "mini_rb",
    [
      "АГЛ",
      "АГЛ Т2",
      "Разъярённая Секехмет (Кошка)",
      "Разъярённый Морфеос",
      "Разъярённая Марли",
    ],
  ],
  ["pvp", "prime", ["Алтарь", "Фесаникс"]],
  [
    "raid",
    "prime",
    [
      "Ксанатос",
      "Калидис",
      "Анталлон",
      "Разъярённый Кракен",
      "Голиаф",
      "Левиафан",
      "Разъярённый Левиафан",
      "Кракен",
      "Калеиль",
      "Месания",
      "Авиара",
    ],
  ],
];
const activities = rules.flatMap(([, , names]) =>
  names.map((name) =>
    Object.freeze({
      name,
      id: name,
      weight: name === "АГЛ" ? 50 : name === "Авиара" ? 75 : 100,
      version: 1,
    }),
  ),
);
const infer = (content, filename = "image.png") =>
  inferActivity({ content, filename, activities });

test("only exact catalog entries map to the known activity types and sources", () => {
  for (const [mode, source, names] of rules) {
    for (const name of names) {
      const activity = activities.find((a) => a.name === name);
      const result = infer(name.toUpperCase().replaceAll("Ё", "Е"));
      assert.deepEqual(result, {
        activity,
        mode,
        source,
        weight: activity.weight,
      });
      assert.equal(result.activity, activity);
    }
  }
});

test("confirmed aliases, tier notation and explicit mode/source labels", () => {
  for (const [caption, name] of [
    ["Дракона", "Ксанатос"],
    ["Пепелки ПвП Прайм", "Алтарь"],
    ["  калида ", "Калидис"],
    ["Т2 АШЬЯРА", "АГЛ Т2"],
    ["АГЛТ2", "АГЛ Т2"],
    ["агл т 2", "АГЛ Т2"],
    ["АГЛ T2\nPvE\nМини РБ", "АГЛ Т2"],
    ["мини-рб АГЛ-Т2", "АГЛ Т2"],
    ["Марли", "Разъярённая Марли"],
    ["Марли T2", "Разъярённая Марли"],
    ["Морфеос", "Разъярённый Морфеос"],
    ["р морф", "Разъярённый Морфеос"],
    ["Р. Морфеос", "Разъярённый Морфеос"],
    ["Кошка", "Разъярённая Секехмет (Кошка)"],
    ["змея т2", "АГЛ Т2"],
    ["ЗМЕЯ-T2 Мини РБ", "АГЛ Т2"],
    ["ЛЕВИК", "Левиафан"],
    ["Левик т1", "Левиафан"],
    ["Левик т2", "Разъярённый Левиафан"],
    ["Кракен Т2", "Разъярённый Кракен"],
    ["АВИЯРА", "Авиара"],
    ["Жук", "Голиаф"],
    ["Антоха", "Анталлон"],
    ["Т2 Марля", "Разъярённая Марли"],
    ["Феса", "Фесаникс"],
  ])
    assert.equal(infer(caption)?.activity.name, name, caption);
});

test("coefficient overrides the base using integer hundredths", () => {
  for (const [caption, weight] of [
    ["АГЛ", 50],
    ["АГЛ 1000х3", 50],
    ["Кошка 10000 + 4500", 100],
    ["Морф 6к", 100],
    ["МарляТ2 4500", 100],
    ["Авиара", 75],
    ["алтарь х2", 200],
    ["АГЛ ×2", 200],
    ["АГЛх3", 300],
    ["x 1,25 АГЛ", 125],
    ["АГЛ\nX0.01", 1],
    ["АГЛ Х1000.00", 100000],
  ])
    assert.equal(infer(caption)?.weight, weight, caption);
  for (const coefficient of [
    "x0",
    "×1000,01",
    "х1.001",
    "x-2",
    "x.5",
    "x3 x2",
    "Х2/Х3",
    "x2 раза",
  ])
    assert.equal(infer("АГЛ " + coefficient), null, coefficient);
});

test("an exact filename can supply the title, while disagreeing signals stay pending", () => {
  assert.equal(infer("", "АГЛ_T2_Х1,5.JPEG")?.weight, 150);
  assert.equal(
    infer("  ", "Марли_Т2.webp")?.activity.name,
    "Разъярённая Марли",
  );
  assert.equal(infer("АГЛ", "Screenshot_2026_12_16.png")?.weight, 50);
  assert.equal(infer("АГЛ", "АГЛ_х2.png")?.weight, 200);
  assert.equal(infer("АГЛ х2", "АГЛ_x2.png")?.weight, 200);
  assert.equal(infer("АГЛ", "АГЛ_Т2.png"), null);
  assert.equal(infer("Кракен", "Разъяренный_Кракен.jpg"), null);
  assert.equal(infer("АГЛ x2", "АГЛ_х3.png"), null);
  assert.equal(infer("АГЛ", "АГЛ_ПвП.jpg"), null);
  assert.equal(infer("АГЛ", "АГЛ_х0.001.png"), null);
  assert.equal(infer("АГЛ", "АГЛ_или_Кошка.png"), null);
  assert.equal(infer("не добавлять", "АГЛ.png"), null);
  assert.equal(infer("", "старый_АГЛ.png"), null);
});

test("no guesses from prose, unknown titles, mismatched categories or missing catalog entries", () => {
  for (const content of [
    "",
    "Без названия",
    "сходили на АГЛ",
    "АГЛ?",
    "АГЛ\nКошка",
    "АГЛ + Кракен",
    "АГЛ Т3",
    "АГЛ Прайм",
    "Алтарь PvE",
    "Кошка PvP",
    "Кракен мини рб",
    "Кракен Прайм Мини-РБ",
    "Кракен PvE PvP",
    "Кракен Т3",
    "Левик Мини РБ",
    "змея",
    "змея Т1",
    "змея т2 Прайм",
    "АГЛ\nлишняя строка",
    "ПвЕ Прайм",
  ])
    assert.equal(infer(content), null, content);
  assert.equal(inferActivity({ content: "АГЛ", activities: [] }), null);
  assert.equal(
    inferActivity({
      content: "Кракен",
      activities: [{ name: "Разъярённый Кракен", weight: 50 }],
    }),
    null,
  );
  assert.equal(
    inferActivity({
      content: "Кошка",
      activities: [...activities, { name: "Кошка", weight: 100 }],
    }),
    null,
  );
  assert.equal(
    inferActivity({
      content: "АГЛ",
      activities: [...activities, activities[0]],
    }),
    null,
  );
  assert.equal(
    inferActivity({ content: "АГЛ", activities: [{ name: "АГЛ", weight: 0 }] }),
    null,
  );
  assert.equal(
    inferActivity({
      content: "Другое",
      activities: [{ name: "Другое", weight: 100 }],
    }),
    null,
  );
});
