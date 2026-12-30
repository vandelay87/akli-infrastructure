import { createInMemoryEntriesStore } from "./paper-plane-entries-memory";
import { CONTRACT_PAGE_SIZE, describeEntriesStoreContract } from "./paper-plane-entries.contract";

describeEntriesStoreContract("In-memory", async (entries, newEntryId) =>
  createInMemoryEntriesStore({ entries, newEntryId, pageSize: CONTRACT_PAGE_SIZE }),
);
