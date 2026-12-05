const collator = new Intl.Collator('en', { numeric: true });

export function sortByTableNumber<T extends { id: string; number: string }>(tables: T[]): T[] {
  return tables.sort(
    (a, b) => collator.compare(a.number, b.number) || collator.compare(a.id, b.id),
  );
}
