export function assertDemoSeedDatabaseIsEmpty(populatedCollectionNames: readonly string[]): void {
  const populated = [...new Set(
    populatedCollectionNames
      .filter(name => name.trim().length > 0 && !name.startsWith('system.')),
  )].sort();

  if (populated.length > 0) {
    throw new Error(
      `[Demo Seed Guard] Refusing to seed a non-empty database. Existing collections contain records: ${populated.join(', ')}. Use a fresh isolated test database; no existing records were changed.`,
    );
  }
}
