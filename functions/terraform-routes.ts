import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { block } from "./terraform-table";

export interface TerraformRoute {
  routeKey: string;
  /** The name of the Lambda function the route sends requests to. */
  functionName: string;
  /** Whether the route sits behind the JWT authorizer. */
  auth: boolean;
}

const blockBody = (definition: string) => definition.slice(definition.indexOf("{") + 1);

/**
 * Every route of every `http-api` module in a Terraform root, followed through
 * the module's `functions` to the Lambda function it reaches. Test support only.
 */
export const terraformRoutes = (dir: string): TerraformRoute[] => {
  const source = readdirSync(dir)
    .filter((file) => file.endsWith(".tf"))
    .map((file) => readFileSync(join(dir, file), "utf8"))
    .join("\n");
  const moduleBlock = (name: string) => block(source, new RegExp(`module "${name}"\\s*\\{`));
  const lambdaName = (module: string) =>
    moduleBlock(module).match(/\n\s*name\s*=\s*"([^"]+)"/)?.[1] ?? module;

  return [...source.matchAll(/module "(\w+)"\s*\{/g)]
    .map(([, name]) => moduleBlock(name))
    .filter((api) => /source\s*=\s*"[./]*\/modules\/http-api"/.test(api))
    .flatMap((api) => {
      const functions = Object.fromEntries(
        [
          ...blockBody(block(api, /\n\s*functions\s*=\s*\{/)).matchAll(
            /(\w+)\s*=\s*\{[^}]*function_name\s*=\s*module\.(\w+)\.function_name/g,
          ),
        ].map(([, key, module]) => [key, lambdaName(module)]),
      );
      return [...block(api, /\n\s*routes\s*=\s*\{/).matchAll(/"([^"]+)"\s*=\s*\{([^}]*)\}/g)].map(
        ([, routeKey, settings]) => {
          const functionName = functions[settings.match(/function\s*=\s*"(\w+)"/)?.[1] ?? ""];
          if (!functionName) throw new Error(`No function found for route ${routeKey}`);
          return { routeKey, functionName, auth: /authorizer\s*=\s*"jwt"/.test(settings) };
        },
      );
    });
};
