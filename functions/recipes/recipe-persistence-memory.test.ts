import { createInMemoryRecipePersistence } from "./recipe-persistence-memory";
import { describeRecipePersistenceContract } from "./recipe-persistence.contract";

describeRecipePersistenceContract("In-memory", async (rows) => {
  const persistence = createInMemoryRecipePersistence(rows);
  return { ...persistence, storedRow: async (id: string) => persistence.rows.get(id) };
});
