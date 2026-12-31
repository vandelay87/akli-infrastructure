import { join } from "node:path";

import { describe, expect, it } from "@jest/globals";

import { routes as authAdminRoutes } from "./auth/auth-admin-handler";
import { routes as authRoutes } from "./auth/auth-handler";
import type { Routes } from "./http-handler";
import { routes as paperPlaneRoutes } from "./paper-plane/paper-plane-handler";
import { routes as pokedexRoutes } from "./pokedex/pokedex-handler";
import { routes as recipeRoutes } from "./recipes/recipe-handler";
import { routes as recipeImageRoutes } from "./recipes/recipe-image-handler";
import { terraformRoutes } from "./terraform-routes";

const PROD = join(__dirname, "..", "terraform", "prod");

/** Each handler's route table, by the name of the function Terraform deploys it as. */
const HANDLERS: Record<string, Routes> = {
  "auth-admin-handler": authAdminRoutes,
  "auth-handler": authRoutes,
  "paper-plane-handler": paperPlaneRoutes,
  "pokedex-handler": pokedexRoutes,
  "recipes-handler": recipeRoutes,
  "recipes-image-handler": recipeImageRoutes,
};

const terraform = terraformRoutes(PROD);

describe.each(Object.entries(HANDLERS))("%s", (functionName, routes) => {
  it("serves exactly the routes Terraform sends it, expecting claims exactly where the JWT authorizer sits", () => {
    const inTerraform = Object.fromEntries(
      terraform
        .filter((route) => route.functionName === functionName)
        .map((route) => [route.routeKey, route.auth]),
    );
    const inCode = Object.fromEntries(
      Object.entries(routes).map(([routeKey, route]) => [routeKey, route.auth === true]),
    );

    expect(inCode).toEqual(inTerraform);
  });
});
