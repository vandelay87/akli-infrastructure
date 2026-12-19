# Glossary

## App Site

An app served from its own subdomain of akli.dev (pokedex., sandbox., storybook., plane.), out of its own private bucket, and published only by that app's own repo through its own Deploy Role. Every new per-app subdomain is an App Site.

## Deploy Role

The identity an app repo's CI assumes to publish its build. It trusts only that repo's `main` branch and can touch only that app's own bucket. No app repo holds long-lived AWS keys.

_Avoid_: deploy user, deploy key

## Recipe Image

One image a recipe owns, identified by the recipe's slug and its Slot. Each Recipe Image is served as three Variants.

_Avoid_: image type

## Slot

The place a Recipe Image fills in its recipe: the cover, or one step (named by its step ID). A recipe has at most one image per Slot.

## Variant

One served size of a Recipe Image: thumb, medium or full.

## Slug Lock

A recipe's slug is fixed once any of its Recipe Images has been processed, because the slug names where those images are served from.
