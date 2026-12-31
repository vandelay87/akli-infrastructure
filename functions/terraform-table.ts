import { readFileSync } from "node:fs";

export const block = (source: string, header: RegExp): string => {
  const start = source.search(header);
  if (start < 0) throw new Error(`No block matching ${header}`);
  let depth = 0;
  for (let i = source.indexOf("{", start); i < source.length; i++) {
    if (source[i] === "{") depth++;
    if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`Unterminated block matching ${header}`);
};

const nestedBlocks = (source: string, name: string): string[] => {
  const found: string[] = [];
  let rest = source;
  const header = new RegExp(`\\n\\s*${name}\\s*\\{`);
  while (header.test(rest)) {
    const inner = block(rest, header);
    found.push(inner);
    rest = rest.slice(rest.indexOf(inner) + inner.length);
  }
  return found;
};

const attribute = (source: string, name: string): string | undefined =>
  source.match(new RegExp(`${name}\\s*=\\s*"([^"]+)"`))?.[1];

const list = (source: string, name: string): string[] | undefined =>
  source
    .match(new RegExp(`${name}\\s*=\\s*\\[([^\\]]*)\\]`))?.[1]
    .match(/"[^"]+"/g)
    ?.map((item) => item.slice(1, -1));

export interface TerraformIndex {
  name?: string;
  hashKey?: string;
  rangeKey?: string;
  projection?: string;
  nonKeyAttributes?: string[];
}

/**
 * A DynamoDB table's key, attributes, indexes and TTL attribute as a
 * Terraform file declares them, for checking an adapter's schema constant. Test support only.
 */
export const terraformTable = (path: string, resource: string) => {
  const table = block(
    readFileSync(path, "utf8"),
    new RegExp(`resource "aws_dynamodb_table" "${resource}"`),
  );
  const ttl = nestedBlocks(table, "ttl").find((definition) =>
    /enabled\s*=\s*true/.test(definition),
  );
  return {
    hashKey: attribute(table, "hash_key"),
    ttlAttribute: ttl && attribute(ttl, "attribute_name"),
    attributes: Object.fromEntries(
      nestedBlocks(table, "attribute").map((definition) => [
        attribute(definition, "name") ?? "",
        attribute(definition, "type"),
      ]),
    ),
    indexes: nestedBlocks(table, "global_secondary_index").map((index): TerraformIndex => {
      const keys = nestedBlocks(index, "key_schema");
      const keyOf = (type: string) => keys.find((key) => attribute(key, "key_type") === type);
      const rangeKey = keyOf("RANGE");
      const nonKeyAttributes = list(index, "non_key_attributes");
      return {
        name: attribute(index, "name"),
        hashKey: attribute(keyOf("HASH") ?? "", "attribute_name"),
        ...(rangeKey ? { rangeKey: attribute(rangeKey, "attribute_name") } : {}),
        projection: attribute(index, "projection_type"),
        ...(nonKeyAttributes ? { nonKeyAttributes } : {}),
      };
    }),
  };
};

export const byName = (a: { name?: string }, b: { name?: string }) =>
  (a.name ?? "").localeCompare(b.name ?? "");
