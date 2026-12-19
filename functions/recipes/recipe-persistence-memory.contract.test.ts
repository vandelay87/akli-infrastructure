import { createInMemoryRecipePersistence } from './recipe-persistence-memory'
import { describeRecipePersistenceContract } from './recipe-persistence.contract'

describeRecipePersistenceContract('In-memory', async (rows) => createInMemoryRecipePersistence(rows))
