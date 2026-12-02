import type { ItemDto } from "../types/management";

const normalizeId = (value: string) => value.trim().toLowerCase();
export const isReferenceOnly = (item: ItemDto) => item.availability === "referenceOnly";

export function findExactItem(items: ItemDto[], value: string) {
  const id = normalizeId(value);
  return items.find((item) => normalizeId(item.id) === id);
}

export function itemSuggestions(items: ItemDto[], query: string): ItemDto[] {
  const needle = normalizeId(query);
  const exact = (item: ItemDto) => normalizeId(item.id) === needle;
  return items
    .filter((item) => !isReferenceOnly(item) || exact(item))
    .sort((a, b) => Number(exact(b)) - Number(exact(a))
      || (a.name || a.id).localeCompare(b.name || b.id, undefined, { sensitivity: "base", numeric: true }));
}

export function itemPickerLabel(item: ItemDto): string {
  const title = item.name && item.name !== item.id ? `${item.name} · ${item.id}` : item.id;
  return isReferenceOnly(item) ? `Reference only · ${title}` : title;
}
