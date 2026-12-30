import { DynamoDBClient, ScanCommand, GetItemCommand } from "@aws-sdk/client-dynamodb";
import { unmarshall } from "@aws-sdk/util-dynamodb";

import type { Routes } from "../http-handler";
import { createHttpHandler, error, json } from "../http-handler";

const client = new DynamoDBClient({});
const TABLE_NAME = process.env.TABLE_NAME!;

const pokemonNotFound = () => error(404, "pokemon-not-found", "There is no Pokémon with this ID.");

export const routes: Routes = {
  "GET /pokedex/pokemon": {
    run: async () => {
      const result = await client.send(
        new ScanCommand({
          TableName: TABLE_NAME,
          ProjectionExpression: "id, #n, types, sprite",
          ExpressionAttributeNames: { "#n": "name" },
        }),
      );
      const items = (result.Items || []).map((item) => unmarshall(item));
      return json(200, { pokemon: items, count: items.length, nextToken: null });
    },
  },
  "GET /pokedex/pokemon/{id}": {
    run: async ({ event }) => {
      const idParam = event.pathParameters?.id;
      const id = Number(idParam);
      if (!idParam || isNaN(id)) return pokemonNotFound();

      const result = await client.send(
        new GetItemCommand({
          TableName: TABLE_NAME,
          Key: { id: { N: String(id) } },
        }),
      );
      if (!result.Item) return pokemonNotFound();

      return json(200, unmarshall(result.Item));
    },
  },
};

export const handler = createHttpHandler(routes);
