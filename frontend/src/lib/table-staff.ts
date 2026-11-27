/** Staff marked absent today neither own nor back up any table, so their tables show as unassigned. */
export function withoutAbsentStaff<
  T extends {
    owner_user_id?: string | null;
    owner_name?: string | null;
    backup_user_id?: string | null;
  },
>(tables: T[], present: ReadonlySet<string>): T[] {
  return tables.map((table) => {
    const ownerGone = Boolean(table.owner_user_id) && !present.has(table.owner_user_id as string);
    const backupGone =
      Boolean(table.backup_user_id) && !present.has(table.backup_user_id as string);
    if (!ownerGone && !backupGone) return table;
    return {
      ...table,
      ...(ownerGone ? { owner_user_id: null, owner_name: null } : {}),
      ...(backupGone ? { backup_user_id: null } : {}),
    };
  });
}
