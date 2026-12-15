// Adds columns that a table made by an older version of the site doesn't have yet.

/**
 * @param {D1Database} db
 * @param {string} table
 * @param {Record<string, string>} columns name -> column definition after the name
 */
export async function addMissingColumns(db, table, columns) {
  const { results } = await db.prepare(`PRAGMA table_info(${table})`).all();
  const have = new Set((results ?? []).map((row) => String(row.name)));
  for (const [name, definition] of Object.entries(columns)) {
    if (!have.has(name)) await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`).run();
  }
}
