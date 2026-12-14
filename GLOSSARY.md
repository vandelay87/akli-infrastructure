# Glossary

## App Site

An app served from its own subdomain of akli.dev (pokedex., sandbox., storybook., plane.), out of its own private bucket, and published only by that app's own repo through its own Deploy Role. Every new per-app subdomain is an App Site.

## Deploy Role

The identity an app repo's CI assumes to publish its build. It trusts only that repo's `main` branch and can touch only that app's own bucket. No app repo holds long-lived AWS keys.

_Avoid_: deploy user, deploy key
