# Terraform replaces CDK, in one live root, adopting what the outside world can see

akli.dev's infrastructure moves from AWS CDK (12 CloudFormation stacks) to Terraform. The cross-stack and cross-region wiring CDK needed (exported outputs, SSM-backed cross-region references, custom-resource helpers) was the main source of friction, and Terraform's provider aliases and single dependency graph make that wiring plain references.

We use one `live` root module with one state for the whole estate, plus a separate `bootstrap` root for the state bucket and CI's own role. We considered one state per former stack, but this is a single-owner, single-environment estate: separate states would mostly add `terraform_remote_state` plumbing without reducing any real blast radius. Modules are used only where something repeats (App Sites, HTTP APIs, Lambda functions).

The move does not recreate everything. A resource is **adopted** (imported into Terraform state, left running) when it holds data or is referenced from outside this repo: the hosted zone, certificates, DynamoDB tables, the Cognito pool and client, the recipe-images bucket, the CloudFront distributions, the SSR function, the GitHub OIDC provider and the Deploy Roles. Everything internal is **recreated** cleanly. The one exception is the App Site and site buckets: their CDK-generated names are recreated as clean names, because each one is entirely refilled by its app repo's CI.

## Considered options

- **Rebuild everything in parallel and switch DNS**: no CDK names survive, but the user data (Cognito passwords cannot be exported) and the hosted zone (new nameservers) make it unsafe.
- **Adopt everything**: no downtime, but keeps CDK-generated names and CDK-shaped internals forever.
