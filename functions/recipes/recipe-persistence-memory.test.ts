import { createInMemoryRecipePersistence } from "./recipe-persistence-memory";
import { describeRecipePersistenceContract } from "./recipe-persistence.contract";

describeRecipePersistenceContract("In-memory", (rows) => {
  const persistence = createInMemoryRecipePersistence(rows);
  return Promise.resolve({
    ...persistence,
    storedRow: (id: string) => Promise.resolve(persistence.rows.get(id)),
  });
});
