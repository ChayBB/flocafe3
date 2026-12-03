type HeldTable = {
  owner_user_id?: string | null;
  backup_user_id?: string | null;
  owner_user_ids?: string[];
  backup_user_ids?: string[];
};

/** Whether the person is one of the table's main staff (several may share it in manager mode). */
export function isTableMain(table: HeldTable, userId: string | null | undefined): boolean {
  if (!userId) return false;
  return table.owner_user_ids?.includes(userId) ?? table.owner_user_id === userId;
}

/** Whether the person is one of the table's backup staff. */
export function isTableBackup(table: HeldTable, userId: string | null | undefined): boolean {
  if (!userId) return false;
  return table.backup_user_ids?.includes(userId) ?? table.backup_user_id === userId;
}

/** Staff marked absent today neither own nor back up any table, so their tables show as unassigned. */
export function withoutAbsentStaff<T extends HeldTable & { owner_name?: string | null }>(
  tables: T[],
  present: ReadonlySet<string>,
): T[] {
  return tables.map((table) => {
    const ownerGone = Boolean(table.owner_user_id) && !present.has(table.owner_user_id as string);
    const backupGone =
      Boolean(table.backup_user_id) && !present.has(table.backup_user_id as string);
    const sharedGone = [...(table.owner_user_ids ?? []), ...(table.backup_user_ids ?? [])].some(
      (id) => !present.has(id),
    );
    if (!ownerGone && !backupGone && !sharedGone) return table;
    return {
      ...table,
      ...(ownerGone ? { owner_user_id: null, owner_name: null } : {}),
      ...(backupGone ? { backup_user_id: null } : {}),
      ...(table.owner_user_ids && {
        owner_user_ids: table.owner_user_ids.filter((id) => present.has(id)),
      }),
      ...(table.backup_user_ids && {
        backup_user_ids: table.backup_user_ids.filter((id) => present.has(id)),
      }),
    };
  });
}
