import { join } from "node:path";

import { describe, expect, it } from "@jest/globals";

import { terraformTable } from "../terraform-table";
import { RATE_LIMITS_TABLE_SCHEMA } from "./paper-plane-rate-limiter-dynamodb";

const PAPER_PLANE_TF = join(__dirname, "../../terraform/prod/paper_plane.tf");

describe("RATE_LIMITS_TABLE_SCHEMA", () => {
  it("matches the rate limits table's key, attributes and expiry in Terraform", () => {
    const terraform = terraformTable(PAPER_PLANE_TF, "paper_plane_rate_limits");

    expect(RATE_LIMITS_TABLE_SCHEMA).toEqual({
      hashKey: terraform.hashKey,
      attributes: terraform.attributes,
      ttlAttribute: terraform.ttlAttribute,
    });
    expect(terraform.indexes).toEqual([]);
  });
});
