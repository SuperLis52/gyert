// Fixed order. A serial is permanent even when presentation changes.
export const handles = [
  "e",
  "n",
  "nik",
  "nikita",
  "razrab",
  "ellis",
  "zamotti",
  "developer",
  "founder",
  "crow",
  "gold",
];
export const series = {
  developer: "Developer",
  names: "Usernames",
  genesis: "Genesis",
};
export const poses = ["Код", "Идея", "Релиз"],
  backgrounds = ["Aurora", "Twilight", "Sunrise"],
  patterns = ["Grid", "Stars", "Waves"];
export const catalog = Object.entries(series).flatMap(([group, title]) =>
  Array.from(
    {
      length:
        group === "developer" ? 27 : group === "names" ? handles.length : 100,
    },
    (_, i) => {
      const serial = String(i + 1).padStart(3, "0");
      const id = group + "-" + serial;
      const traits =
        group === "developer"
          ? [
              ["Модель", poses[i % 3]],
              ["Фон", backgrounds[Math.floor(i / 3) % 3]],
              ["Узор", patterns[Math.floor(i / 9)]],
            ]
          : group === "names"
            ? [["Длина", String(handles[i].length)]]
            : [
                ["Серия", "First Generation"],
                ["Спектр", String((i % 10) + 1)],
              ];
      return {
        group,
        index: i,
        id,
        name: group === "names" ? "@" + handles[i] : title + " #" + serial,
        image: "/ton/art/" + id + ".png",
        attributes: traits.map(([trait_type, value]) => ({
          trait_type,
          value,
        })),
      };
    },
  ),
);
export function quote(cents) {
  if (!Number.isSafeInteger(cents) || cents < 5000 || cents > 100000000)
    return null;
  const fee = Math.round((cents * 2) / 100);
  return { fee, net: cents - 2000 - fee };
}
